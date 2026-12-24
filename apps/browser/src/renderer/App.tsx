import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Artifact,
  ComparePlansConstraints,
  Evidence,
  Run,
  RuntimeEvent,
} from '@intra/runtime';
import type {
  BrowserTabInfo,
  ModelSettingsView,
  PendingExternalApproval,
  TaskListEntry,
} from '../shared/ipc-types.ts';

type ActiveSurface =
  | { kind: 'web'; tabId: string }
  | { kind: 'task'; taskId: string };

export function App() {
  const [tabs, setTabs] = useState<BrowserTabInfo[]>([]);
  const [surface, setSurface] = useState<ActiveSurface | null>(null);
  const [addressInput, setAddressInput] = useState('');

  // Dual-state browser controls: clean browser by default, expands into 3-column workspace on task
  const [showDispatchLeft, setShowDispatchLeft] = useState(false);
  const [showWaypointRight, setShowWaypointRight] = useState(false);

  // Tasks & Runs
  const [taskEntries, setTaskEntries] = useState<TaskListEntry[]>([]);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeArtifact, setActiveArtifact] = useState<Artifact | null>(null);
  const [runEvents, setRunEvents] = useState<RuntimeEvent[]>([]);
  const [inspectedEvidence, setInspectedEvidence] = useState<{
    evidence: Evidence;
    calculation: string;
  } | null>(null);

  // Constraint editor state
  const [seats, setSeats] = useState(12);
  const [budgetCny, setBudgetCny] = useState(1200);
  const [billing, setBilling] = useState<'monthly' | 'annual' | 'any'>('monthly');
  const [requireGuests, setRequireGuests] = useState(true);

  // Modals & notifications
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [cmdkGoal, setCmdkGoal] = useState(
    '用我选中的定价页，给 12 人团队挑一个支持访客且可以按月付款的方案。月预算 1,200 元。',
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<ModelSettingsView | null>(null);
  const [settingsMode, setSettingsMode] = useState<'fixture' | 'byok'>('fixture');
  const [settingsBaseUrl, setSettingsBaseUrl] = useState('https://api.openai.com/v1');
  const [settingsModelId, setSettingsModelId] = useState('gpt-4o-mini');
  const [settingsApiKey, setSettingsApiKey] = useState('');

  const [pendingApproval, setPendingApproval] = useState<PendingExternalApproval | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  const refreshTasks = useCallback(async (selectTaskId?: string, selectRunId?: string) => {
    const list = await window.intra.tasks.list();
    setTaskEntries(list);

    const targetTask =
      list.find((e) => e.task.id === (selectTaskId ?? activeTaskId)) ?? list[0] ?? null;

    if (targetTask) {
      setActiveTaskId(targetTask.task.id);
      const targetRun =
        targetTask.runs.find((r) => r.id === (selectRunId ?? activeRunId)) ??
        targetTask.runs.at(-1) ??
        null;

      if (targetRun) {
        setActiveRunId(targetRun.id);
        setSeats(targetRun.constraints.seats);
        setBudgetCny(targetRun.constraints.monthly_budget_cny);
        setBilling(targetRun.constraints.billing);
        setRequireGuests(targetRun.constraints.required_features.includes('guests'));

        const evs = await window.intra.runs.events(targetRun.id, 0);
        setRunEvents(evs);

        if (targetRun.artifactId) {
          const art = await window.intra.artifacts.get(targetRun.artifactId);
          setActiveArtifact(art);
        } else {
          setActiveArtifact(null);
        }
      }
    } else {
      setActiveTaskId(null);
      setActiveRunId(null);
      setActiveArtifact(null);
      setRunEvents([]);
    }
  }, [activeRunId, activeTaskId]);

  // Initial load & IPC listeners
  useEffect(() => {
    void (async () => {
      const init = await window.intra.tabs.list();
      setTabs(init.tabs);
      if (init.activeTabId) {
        setSurface({ kind: 'web', tabId: init.activeTabId });
        const active = init.tabs.find((t) => t.id === init.activeTabId);
        if (active) setAddressInput(active.url);
      }

      const s = await window.intra.settings.get();
      setSettings(s);
      setSettingsMode(s.mode);
      setSettingsBaseUrl(s.baseUrl);
      setSettingsModelId(s.modelId);

      await refreshTasks();
    })();

    const unsubTabs = window.intra.tabs.onUpdated(({ tabs: nextTabs, activeTabId }) => {
      setTabs(nextTabs);
      setSurface((prev) => {
        if (prev?.kind === 'task') return prev;
        if (activeTabId) {
          const found = nextTabs.find((t) => t.id === activeTabId);
          if (found) setAddressInput(found.url);
          return { kind: 'web', tabId: activeTabId };
        }
        return prev;
      });
    });

    const unsubEvents = window.intra.runs.onEvent((ev) => {
      setRunEvents((prev) => {
        if (prev.length > 0 && prev[0]?.runId !== ev.runId) return [ev];
        if (prev.some((x) => x.seq === ev.seq && x.runId === ev.runId)) return prev;
        return [...prev, ev];
      });
      if (
        ev.type === 'artifact.created' ||
        (ev.type === 'run.status_changed' &&
          ['succeeded', 'partial', 'failed', 'cancelled', 'paused'].includes(
            String(ev.payload.status),
          ))
      ) {
        void refreshTasks(undefined, ev.runId);
      }
    });

    const unsubApproval = window.intra.externalIpc.onApprovalRequired((req) => {
      setPendingApproval(req);
      setShowWaypointRight(true);
      showToast('收到本机外部 Agent (@intra/sdk) 委托请求，请在右侧 Waypoint 审批');
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdkOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setCmdkOpen(false);
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      unsubTabs();
      unsubEvents();
      unsubApproval();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [refreshTasks, showToast]);

  // Keep native WebContentsView geometry synced with React center stage & hide when modals/task view cover it
  const syncWebViewBounds = useCallback(() => {
    const el = viewportRef.current;
    const isWebVisible =
      surface?.kind === 'web' && !cmdkOpen && !settingsOpen && Boolean(el);

    if (!el || !isWebVisible) {
      void window.intra.tabs.setViewportBounds({
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        visible: false,
      });
      return;
    }

    const rect = el.getBoundingClientRect();
    void window.intra.tabs.setViewportBounds({
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      visible: rect.width > 10 && rect.height > 10,
    });
  }, [cmdkOpen, settingsOpen, surface]);

  useEffect(() => {
    syncWebViewBounds();
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => syncWebViewBounds());
    ro.observe(el);
    window.addEventListener('resize', syncWebViewBounds);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', syncWebViewBounds);
    };
  }, [syncWebViewBounds, showDispatchLeft, showWaypointRight]);

  const activeWebTab = useMemo(
    () => (surface?.kind === 'web' ? tabs.find((t) => t.id === surface.tabId) ?? null : null),
    [surface, tabs],
  );

  const selectedTabs = useMemo(() => tabs.filter((t) => t.selectedForTask), [tabs]);

  const currentTaskEntry = useMemo(
    () => taskEntries.find((e) => e.task.id === activeTaskId) ?? null,
    [activeTaskId, taskEntries],
  );

  const currentRun: Run | null = useMemo(
    () => currentTaskEntry?.runs.find((r) => r.id === activeRunId) ?? currentTaskEntry?.runs.at(-1) ?? null,
    [activeRunId, currentTaskEntry],
  );

  const switchToWebTab = async (tabId: string) => {
    setSurface({ kind: 'web', tabId });
    await window.intra.tabs.activate(tabId);
    const t = tabs.find((x) => x.id === tabId);
    if (t) setAddressInput(t.url);
  };

  const switchToTaskTab = async (taskId: string, runId?: string) => {
    await window.intra.tabs.activate(null);
    setSurface({ kind: 'task', taskId });
    setShowDispatchLeft(true);
    setShowWaypointRight(true);
    await refreshTasks(taskId, runId);
  };

  const handleAddressSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = addressInput.trim();
    if (!trimmed) return;

    // Natural language intent shortcut directly from omnibox!
    const looksLikeTaskIntent =
      !trimmed.startsWith('http://') &&
      !trimmed.startsWith('https://') &&
      !trimmed.startsWith('file://') &&
      !/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(\/.*)?$/.test(trimmed) &&
      trimmed.length >= 10;

    if (looksLikeTaskIntent) {
      setCmdkGoal(trimmed);
      setCmdkOpen(true);
      return;
    }

    if (surface?.kind === 'web') {
      await window.intra.tabs.navigate(surface.tabId, trimmed);
    } else {
      const created = await window.intra.tabs.create(trimmed);
      setSurface({ kind: 'web', tabId: created.id });
    }
  };

  const handleStartNewTask = async () => {
    const targetTabIds =
      selectedTabs.length > 0 ? selectedTabs.map((t) => t.id) : tabs.slice(0, 5).map((t) => t.id);

    if (targetTabIds.length === 0) {
      showToast('请先至少打开一个网页标签');
      return;
    }

    const constraints: ComparePlansConstraints = {
      seats,
      monthly_budget_cny: budgetCny,
      billing,
      required_features: requireGuests ? ['guests'] : [],
    };

    setCmdkOpen(false);
    setShowDispatchLeft(true);
    setShowWaypointRight(true);
    setInspectedEvidence(null);

    const { taskId, runId } = await window.intra.tasks.createFromSelectedTabs({
      goal: cmdkGoal,
      tabIds: targetTabIds,
      constraints,
    });

    await window.intra.tabs.activate(null);
    setSurface({ kind: 'task', taskId });
    await refreshTasks(taskId, runId);
    showToast('已派发跨网页选型任务');
  };

  const handleRerun = async (reuseFacts: boolean) => {
    if (!activeTaskId) return;
    setInspectedEvidence(null);
    const { runId } = await window.intra.tasks.rerun({
      taskId: activeTaskId,
      changes: {
        seats,
        monthly_budget_cny: budgetCny,
        billing,
        required_features: requireGuests ? ['guests'] : [],
      },
      reuseFacts,
    });
    await switchToTaskTab(activeTaskId, runId);
    showToast(
      reuseFacts
        ? `已复用事实零调用重算（${seats} 人 / ¥${budgetCny}）`
        : '已重新采集网页并生成新版本',
    );
  };

  const handleInspectCandidateEvidence = async (evidenceIds: string[], calculation: string) => {
    const firstId = evidenceIds[0];
    if (!firstId) {
      showToast('该条目无关联原文引文');
      return;
    }
    try {
      const ev = await window.intra.evidence.get(firstId);
      setInspectedEvidence({ evidence: ev, calculation });
    } catch {
      showToast('未能读取原文证据');
    }
  };

  const handleJumpToQuote = async () => {
    if (!inspectedEvidence) return;
    const { sourceId, locator } = inspectedEvidence.evidence;
    setSurface({ kind: 'web', tabId: sourceId });
    const found = await window.intra.tabs.focusQuote(sourceId, locator.exactText);
    showToast(found ? '已在原网页中滚动并高亮证据段落' : '已切换至来源页（页面内容可能已变化）');
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const updated = await window.intra.settings.update({
      mode: settingsMode,
      baseUrl: settingsBaseUrl,
      modelId: settingsModelId,
      apiKey: settingsApiKey || undefined,
    });
    setSettings(updated);
    setSettingsApiKey('');
    setSettingsOpen(false);
    showToast(
      updated.mode === 'byok'
        ? `已切换至 BYOK 模型：${updated.modelId}`
        : '已切换至离线确定性提取模式',
    );
  };

  return (
    <div className="app-shell">
      {/* 1. Top Tab Strip (Web Tabs + Persistent Task Tab) */}
      <div className="tab-bar">
        {tabs.map((tab) => {
          const isActive = surface?.kind === 'web' && surface.tabId === tab.id;
          return (
            <div
              key={tab.id}
              className={`tab-item ${isActive ? 'active' : ''}`}
              onClick={() => void switchToWebTab(tab.id)}
            >
              <span
                title={tab.selectedForTask ? '已勾选参与任务（点击取消）' : '勾选此页参与任务'}
                className={`tab-check ${tab.selectedForTask ? 'checked' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void window.intra.tabs.toggleSelected(tab.id);
                }}
              >
                {tab.selectedForTask ? '✓' : ''}
              </span>
              <span className="tab-title">{tab.title || '新标签页'}</span>
              {tabs.length > 1 && (
                <span
                  className="tab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    void window.intra.tabs.close(tab.id);
                  }}
                >
                  ×
                </span>
              )}
            </div>
          );
        })}

        <button
          className="icon-btn"
          title="新建网页标签"
          onClick={() => void window.intra.tabs.create('https://example.com')}
          style={{ marginBottom: 3 }}
        >
          +
        </button>

        {currentTaskEntry && (
          <div
            className={`tab-item task-tab ${
              surface?.kind === 'task' && surface.taskId === currentTaskEntry.task.id
                ? 'active'
                : ''
            }`}
            onClick={() => void switchToTaskTab(currentTaskEntry.task.id)}
          >
            <span>✦</span>
            <span className="tab-title">任务 · 选型对比</span>
            {currentRun && (
              <span className="badge badge-ok" style={{ padding: '1px 6px' }}>
                v{currentRun.version}
              </span>
            )}
          </div>
        )}
      </div>

      {/* 2. Unified Address & Command Bar */}
      <div className="toolbar">
        <button
          className="icon-btn"
          disabled={!activeWebTab?.canGoBack}
          onClick={() => activeWebTab && void window.intra.tabs.goBack(activeWebTab.id)}
          title="后退"
        >
          ←
        </button>
        <button
          className="icon-btn"
          disabled={!activeWebTab?.canGoForward}
          onClick={() => activeWebTab && void window.intra.tabs.goForward(activeWebTab.id)}
          title="前进"
        >
          →
        </button>
        <button
          className="icon-btn"
          disabled={!activeWebTab}
          onClick={() => activeWebTab && void window.intra.tabs.reload(activeWebTab.id)}
          title="刷新（将更新文档版本并使旧授权失效）"
        >
          ↻
        </button>

        <form className="omnibox-form" onSubmit={(e) => void handleAddressSubmit(e)}>
          <span style={{ color: 'var(--brand-strong)', fontWeight: 700 }}>✦</span>
          <input
            className="omnibox-input"
            value={
              surface?.kind === 'task'
                ? `intra://task/${surface.taskId} — ${currentTaskEntry?.task.goal ?? ''}`
                : addressInput
            }
            readOnly={surface?.kind === 'task'}
            onChange={(e) => setAddressInput(e.target.value)}
            placeholder="输入网址浏览，或直接输入你要委托的任务目标…"
          />
          <button
            type="button"
            className="badge badge-neutral"
            style={{ border: 'none', cursor: 'pointer' }}
            onClick={() => setCmdkOpen(true)}
          >
            ⌘K 派活
          </button>
        </form>

        <button
          className={`pill-btn ${selectedTabs.length > 0 ? 'brand' : ''}`}
          onClick={() => setCmdkOpen(true)}
          title="对已勾选标签页发起跨网页选型任务"
        >
          <span>已选 {selectedTabs.length} 页</span>
          <span>· 发起选型</span>
        </button>

        <button
          className={`pill-btn ${showDispatchLeft ? 'brand' : ''}`}
          onClick={() => setShowDispatchLeft((v) => !v)}
        >
          调度台
        </button>

        <button
          className={`pill-btn ${showWaypointRight ? 'brand' : ''}`}
          onClick={() => setShowWaypointRight((v) => !v)}
        >
          Waypoint
        </button>

        <button
          className="pill-btn"
          onClick={() => void window.intra.externalIpc.triggerDemoCall()}
          title="模拟另一个本地 Agent 通过 @intra/sdk 请求当前浏览器执行任务"
        >
          ⚡ SDK 调用演示
        </button>

        <button
          className="icon-btn"
          onClick={() => setSettingsOpen(true)}
          title="模型与安全设置 (BYOK)"
        >
          ⚙
        </button>
      </div>

      {/* 3. Workspace Body: Left Dispatch + Center Stage + Right Waypoint */}
      <div className="workspace-body">
        {/* LEFT COLUMN: 调度台 (Dispatch) */}
        {showDispatchLeft && (
          <aside className="side-panel side-left">
            <div className="panel-header">
              <span>调度台 · DISPATCH</span>
              <button className="icon-btn" onClick={() => setShowDispatchLeft(false)}>
                ×
              </button>
            </div>

            {/* Selected Pages Scope */}
            <div className="card">
              <div className="card-title">
                <span>已勾选来源（{selectedTabs.length}/5）</span>
                <button
                  className="badge badge-ok"
                  style={{ border: 'none', cursor: 'pointer' }}
                  onClick={() => setCmdkOpen(true)}
                >
                  + 新建任务
                </button>
              </div>
              {selectedTabs.length === 0 ? (
                <p className="muted">点击顶部标签左侧方框勾选 2–5 个定价页。</p>
              ) : (
                selectedTabs.map((t) => (
                  <div key={t.id} className="field-row">
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        maxWidth: 165,
                      }}
                    >
                      {t.title}
                    </span>
                    <span className="badge badge-neutral">{t.documentVersion}</span>
                  </div>
                ))
              )}
            </div>

            {/* Active Task Constraints & Zero-Call Recompute */}
            {currentTaskEntry && currentRun && (
              <div className="card">
                <div className="card-title">
                  <span>任务约束条件</span>
                  {currentRun.usage.modelCalls === 0 && (
                    <span className="badge badge-ok">0 模型调用</span>
                  )}
                </div>

                <div className="field-row">
                  <span className="muted">团队人数（席位）</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <button
                      className="btn"
                      style={{ padding: '2px 8px' }}
                      onClick={() => setSeats((s) => Math.max(1, s - 1))}
                    >
                      -
                    </button>
                    <input
                      type="number"
                      className="num-input"
                      style={{ width: 54, textAlign: 'center' }}
                      value={seats}
                      min={1}
                      onChange={(e) => setSeats(Math.max(1, Number(e.target.value) || 1))}
                    />
                    <button
                      className="btn"
                      style={{ padding: '2px 8px' }}
                      onClick={() => setSeats((s) => s + 1)}
                    >
                      +
                    </button>
                  </div>
                </div>

                <div className="field-row">
                  <span className="muted">月预算上限（元）</span>
                  <input
                    type="number"
                    className="num-input"
                    value={budgetCny}
                    step={50}
                    onChange={(e) => setBudgetCny(Math.max(50, Number(e.target.value) || 50))}
                  />
                </div>

                <div className="field-row">
                  <span className="muted">计费周期</span>
                  <select
                    className="num-input"
                    style={{ width: 112, textAlign: 'left' }}
                    value={billing}
                    onChange={(e) =>
                      setBilling(e.target.value as 'monthly' | 'annual' | 'any')
                    }
                  >
                    <option value="monthly">必须支持月付</option>
                    <option value="annual">按年付费</option>
                    <option value="any">周期不限</option>
                  </select>
                </div>

                <div className="field-row">
                  <span className="muted">必备：支持外部访客</span>
                  <input
                    type="checkbox"
                    checked={requireGuests}
                    onChange={(e) => setRequireGuests(e.target.checked)}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginTop: 4 }}>
                  <button className="btn btn-primary" onClick={() => void handleRerun(true)}>
                    复用事实重算
                  </button>
                  <button className="btn" onClick={() => void handleRerun(false)}>
                    重新读取网页
                  </button>
                </div>
              </div>
            )}

            {/* Local SQLite Task Library */}
            <div className="card">
              <div className="card-title">
                <span>本地任务库（SQLite）</span>
                <span className="muted">{taskEntries.length} 项</span>
              </div>
              {taskEntries.length === 0 ? (
                <p className="muted">尚无历史任务，按 ⌘K 开始第一条选型。</p>
              ) : (
                taskEntries.map((entry) => (
                  <div
                    key={entry.task.id}
                    style={{
                      padding: '8px',
                      borderRadius: 7,
                      background:
                        entry.task.id === activeTaskId ? 'var(--brand-soft)' : 'var(--bg)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <div className="field-row">
                      <button
                        style={{
                          background: 'none',
                          border: 'none',
                          fontWeight: 600,
                          cursor: 'pointer',
                          textAlign: 'left',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          maxWidth: 175,
                        }}
                        onClick={() => void switchToTaskTab(entry.task.id)}
                      >
                        {entry.task.goal}
                      </button>
                      <button
                        className="muted"
                        style={{ background: 'none', border: 'none', cursor: 'pointer' }}
                        title="撤销授权并彻底删除本地快照与成果"
                        onClick={async () => {
                          await window.intra.tasks.delete(entry.task.id);
                          await refreshTasks();
                          if (surface?.kind === 'task' && surface.taskId === entry.task.id) {
                            const firstTab = tabs[0];
                            if (firstTab) await switchToWebTab(firstTab.id);
                          }
                          showToast('已撤销授权并清理该任务全部本地数据');
                        }}
                      >
                        删除
                      </button>
                    </div>
                    <span className="muted">
                      {entry.task.sources.length} 个来源 · {entry.runs.length} 个版本
                    </span>
                  </div>
                ))
              )}
            </div>
          </aside>
        )}

        {/* CENTER COLUMN: 主视图 (Native WebContentsView OR Task Artifact View) */}
        <main className="center-stage">
          {surface?.kind === 'web' && currentTaskEntry && (
            <div className="web-context-strip">
              <span>
                当前浏览来源页（文档版本：{activeWebTab?.documentVersion}）· 网页文本仅在显式授权版本内只读
              </span>
              <button
                className="btn btn-primary"
                style={{ padding: '3px 10px' }}
                onClick={() => void switchToTaskTab(currentTaskEntry.task.id)}
              >
                ← 返回任务结论对比表
              </button>
            </div>
          )}

          {/* Native Electron WebContentsView mounts onto this exact slot */}
          <div
            ref={viewportRef}
            className="web-viewport-slot"
            style={{ display: surface?.kind === 'web' ? 'block' : 'none' }}
          />

          {/* Task Artifact & Evidence Stage */}
          {surface?.kind === 'task' && currentTaskEntry && (
            <div className="task-stage">
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <h2 style={{ fontSize: 18, fontWeight: 700 }}>{currentTaskEntry.task.goal}</h2>
                    {currentTaskEntry.runs.map((r) => (
                      <button
                        key={r.id}
                        className={`pill-btn ${r.id === currentRun?.id ? 'primary' : ''}`}
                        style={{ height: 24, padding: '0 9px' }}
                        onClick={() => void refreshTasks(currentTaskEntry.task.id, r.id)}
                      >
                        第 {r.version} 版{r.usage.modelCalls === 0 ? ' · 0调用' : ''}
                      </button>
                    ))}
                  </div>
                  {currentRun && (
                    <p className="muted" style={{ marginTop: 6 }}>
                      约束：{currentRun.constraints.seats} 人 · 月预算 ¥
                      {currentRun.constraints.monthly_budget_cny} ·{' '}
                      {currentRun.constraints.billing === 'monthly'
                        ? '必须月付'
                        : currentRun.constraints.billing === 'annual'
                          ? '按年付费'
                          : '周期不限'}{' '}
                      · 本版模型调用：{currentRun.usage.modelCalls} 次（{currentRun.modelId}）
                    </p>
                  )}
                </div>

                {activeArtifact && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className="btn"
                      onClick={() => {
                        void navigator.clipboard.writeText(activeArtifact.markdown);
                        showToast('已复制 Markdown 报告到剪贴板');
                      }}
                    >
                      复制 Markdown
                    </button>
                    <button
                      className="btn btn-primary"
                      onClick={async () => {
                        const res = await window.intra.artifacts.exportMarkdown(activeArtifact.id);
                        if (res.saved) showToast(`已导出至 ${res.filePath}`);
                      }}
                    >
                      导出文件
                    </button>
                  </div>
                )}
              </div>

              {!activeArtifact ? (
                <div className="card" style={{ padding: 24 }}>
                  <strong>任务状态：{currentRun?.status ?? '加载中'}</strong>
                  <p className="muted">
                    {currentRun?.status === 'running' || currentRun?.status === 'planning'
                      ? '正在并行采集已选网页快照并核验事实，请查看右侧 Waypoint 轨迹…'
                      : '本次运行暂无可展示成果（可能已取消、暂停或所有来源不可读）。'}
                  </p>
                </div>
              ) : (
                <>
                  {/* Recommendation Banner */}
                  <div
                    className="card"
                    style={{
                      padding: 16,
                      borderColor: activeArtifact.summaryJson.recommendation
                        ? 'var(--brand)'
                        : 'var(--warning)',
                      background: activeArtifact.summaryJson.recommendation
                        ? 'var(--brand-soft)'
                        : 'var(--surface)',
                    }}
                  >
                    {activeArtifact.summaryJson.recommendation ? (
                      <>
                        <div className="field-row">
                          <span style={{ fontSize: 16, fontWeight: 700, color: 'var(--brand-text)' }}>
                            ✓ 推荐方案：{activeArtifact.summaryJson.recommendation.source} · ¥
                            {activeArtifact.summaryJson.recommendation.monthly_cny.toLocaleString()} / 月
                          </span>
                          <span className="badge badge-ok">
                            计算公式：{activeArtifact.summaryJson.recommendation.calculation}
                          </span>
                        </div>
                        <p style={{ fontSize: 12, color: 'var(--brand-text)' }}>
                          覆盖范围：
                          {activeArtifact.scope === 'all_selected_sources'
                            ? '全部已选来源均已核实'
                            : `部分交付（仅核实 ${activeArtifact.summaryJson.verified_sources.join(', ')}）`}
                          。点击下方任意金额或状态可查看原文摘录并跳回网页高亮。
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="field-row">
                          <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--warning)' }}>
                            ! 暂无已确认符合条件的方案
                          </span>
                        </div>
                        <p className="muted">
                          所有已核实候选均超出预算、不满足计费周期，或缺少必备功能原文依据（系统拒绝猜测未知条款）。你可以在左侧修改人数或预算后点击「复用事实重算」。
                        </p>
                      </>
                    )}
                  </div>

                  {/* Structured Comparison Table */}
                  <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                    <table className="comp-table">
                      <thead>
                        <tr>
                          <th>候选来源</th>
                          <th>计费席位</th>
                          <th>归一化费用（点击溯源）</th>
                          <th>计费周期</th>
                          <th>访客权限</th>
                          <th>规则判断</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeArtifact.summaryJson.candidates.map((cand) => (
                          <tr key={cand.source}>
                            <td style={{ fontWeight: 600 }}>
                              {cand.plan_name}{' '}
                              <span className="muted">({cand.source})</span>
                            </td>
                            <td>{cand.effective_seats} 席</td>
                            <td>
                              <button
                                className="link-cell"
                                onClick={() =>
                                  void handleInspectCandidateEvidence(
                                    cand.evidence_refs,
                                    cand.calculation,
                                  )
                                }
                              >
                                {cand.monthly_cny !== null
                                  ? `¥${cand.monthly_cny.toLocaleString()} / 月`
                                  : cand.annual_cny !== null
                                    ? `¥${cand.annual_cny.toLocaleString()} / 年`
                                    : '未公开'}
                              </button>
                            </td>
                            <td>
                              {cand.billing_supported === 'annual_only'
                                ? '仅年付'
                                : cand.billing_supported === 'unknown'
                                  ? '未知'
                                  : '支持月付'}
                            </td>
                            <td>
                              {cand.supports_guests === true ? (
                                <span className="badge badge-ok">支持</span>
                              ) : cand.supports_guests === false ? (
                                <span className="badge badge-err">不支持</span>
                              ) : (
                                <span className="badge badge-warn">未写明</span>
                              )}
                            </td>
                            <td>
                              <span
                                className={`badge ${
                                  cand.verdict === 'eligible'
                                    ? 'badge-ok'
                                    : cand.verdict === 'unknown'
                                      ? 'badge-warn'
                                      : 'badge-neutral'
                                }`}
                              >
                                {cand.reason}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Inline Evidence Drawer */}
                  {inspectedEvidence && (
                    <div
                      className="card"
                      style={{ borderColor: 'var(--brand-strong)', background: 'var(--surface)' }}
                    >
                      <div className="card-title">
                        <span>
                          ◉ 原文证据摘录（来源：{inspectedEvidence.evidence.sourceId} · 采集于{' '}
                          {new Date(inspectedEvidence.evidence.capturedAt).toLocaleTimeString()}）
                        </span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button className="btn btn-primary" onClick={() => void handleJumpToQuote()}>
                            在原网页中定位高亮 →
                          </button>
                          <button className="btn" onClick={() => setInspectedEvidence(null)}>
                            收起
                          </button>
                        </div>
                      </div>
                      <blockquote
                        style={{
                          paddingLeft: 10,
                          borderLeft: '3px solid var(--brand-strong)',
                          fontStyle: 'italic',
                        }}
                      >
                        “{inspectedEvidence.evidence.quote}”
                      </blockquote>
                      <span className="muted">确定性计算过程：{inspectedEvidence.calculation}</span>
                    </div>
                  )}

                  {/* Unresolved Sales Questions */}
                  {activeArtifact.summaryJson.unresolved.length > 0 && (
                    <div className="card">
                      <div className="card-title">待向销售确认的问题</div>
                      <ul style={{ paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {activeArtifact.summaryJson.unresolved.map((q, idx) => (
                          <li key={idx}>{q}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </main>

        {/* RIGHT COLUMN: WAYPOINT (Observability & Human-in-the-Loop Intervention) */}
        {showWaypointRight && (
          <aside className="side-panel side-right">
            <div className="panel-header">
              <span>WAYPOINT · 观测与介入</span>
              <button className="icon-btn" onClick={() => setShowWaypointRight(false)}>
                ×
              </button>
            </div>

            {/* External Agent IPC Approval Banner */}
            {pendingApproval && (
              <div className="card" style={{ borderColor: 'var(--warning)', background: 'var(--warning-soft)' }}>
                <div className="card-title" style={{ color: 'var(--warning)' }}>
                  <span>⚡ 外部 Agent 授权请求</span>
                </div>
                <p style={{ fontSize: 12 }}>
                  <strong>{pendingApproval.agentLabel || pendingApproval.agentId}</strong> 请求读取已选页面（
                  {pendingApproval.sourceIds.join(', ')}）并获取结构化选型摘要：
                </p>
                <p className="muted">“{pendingApproval.goal}”</p>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="btn btn-primary"
                    onClick={async () => {
                      const id = pendingApproval.approvalId;
                      setPendingApproval(null);
                      await window.intra.externalIpc.respondApproval(id, true);
                      setTimeout(() => void refreshTasks(), 250);
                      showToast('已批准外部 Agent 本次只读委托');
                    }}
                  >
                    批准本次只读
                  </button>
                  <button
                    className="btn"
                    onClick={async () => {
                      const id = pendingApproval.approvalId;
                      setPendingApproval(null);
                      await window.intra.externalIpc.respondApproval(id, false);
                      showToast('已拒绝外部 Agent 委托');
                    }}
                  >
                    拒绝
                  </button>
                </div>
              </div>
            )}

            {/* Run Status, Budget & Intervention Buttons */}
            <div className="card">
              <div className="card-title">
                <span>当前运行状态</span>
                <span
                  className={`badge ${
                    currentRun?.status === 'succeeded'
                      ? 'badge-ok'
                      : currentRun?.status === 'partial' || currentRun?.status === 'paused'
                        ? 'badge-warn'
                        : currentRun?.status === 'cancelled' || currentRun?.status === 'failed'
                          ? 'badge-err'
                          : 'badge-neutral'
                  }`}
                >
                  {currentRun?.status ?? 'idle'}
                </span>
              </div>

              {currentRun && (
                <>
                  <div className="field-row">
                    <span className="muted">模型调用预算</span>
                    <span>
                      {currentRun.usage.modelCalls} / {currentRun.budget.maxModelCalls} 次
                    </span>
                  </div>
                  <div
                    style={{
                      height: 6,
                      borderRadius: 999,
                      background: 'var(--surface-muted)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        height: '100%',
                        width: `${Math.min(
                          100,
                          (currentRun.usage.modelCalls / currentRun.budget.maxModelCalls) * 100,
                        )}%`,
                        background: 'var(--brand-strong)',
                      }}
                    />
                  </div>

                  <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                    {currentRun.status === 'paused' ? (
                      <button
                        className="btn btn-primary"
                        style={{ flex: 1 }}
                        onClick={async () => {
                          await window.intra.runs.resume(currentRun.id);
                          await refreshTasks(currentRun.taskId, currentRun.id);
                        }}
                      >
                        ▶ 继续运行
                      </button>
                    ) : (
                      <button
                        className="btn"
                        style={{ flex: 1 }}
                        onClick={async () => {
                          await window.intra.runs.pause(currentRun.id);
                          await refreshTasks(currentRun.taskId, currentRun.id);
                        }}
                      >
                        ⏸ 暂停
                      </button>
                    )}
                    <button
                      className="btn"
                      style={{ flex: 1, color: 'var(--danger)' }}
                      onClick={async () => {
                        await window.intra.runs.cancel(currentRun.id);
                        await refreshTasks(currentRun.taskId, currentRun.id);
                        showToast('已广播中止信号');
                      }}
                    >
                      ✕ 停止
                    </button>
                  </div>
                </>
              )}
            </div>

            {/* Event Stream */}
            <div className="card" style={{ flex: 1 }}>
              <div className="card-title">
                <span>实时事件流（Event Stream）</span>
                <span className="muted">{runEvents.length} 条</span>
              </div>
              {runEvents.length === 0 ? (
                <p className="muted">等待任务启动…</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {[...runEvents].reverse().map((ev) => (
                    <div
                      key={`${ev.runId}_${ev.seq}`}
                      style={{
                        padding: '7px 9px',
                        borderRadius: 7,
                        background: 'var(--bg)',
                        fontSize: 12,
                      }}
                    >
                      <div className="field-row">
                        <strong>
                          #{ev.seq} {ev.type}
                        </strong>
                        <span className="muted">
                          {new Date(ev.timestamp).toLocaleTimeString()}
                        </span>
                      </div>
                      <div className="muted" style={{ marginTop: 2, wordBreak: 'break-all' }}>
                        {JSON.stringify(ev.payload)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* ⌘K Command Modal */}
      {cmdkOpen && (
        <div className="modal-backdrop" onClick={() => setCmdkOpen(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: 14, borderBottom: '1px solid var(--border)' }}>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>✦ 向 Intra 主 Agent 委托跨网页任务</div>
              <input
                autoFocus
                style={{
                  width: '100%',
                  padding: '9px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--border-strong)',
                }}
                value={cmdkGoal}
                onChange={(e) => setCmdkGoal(e.target.value)}
              />
            </div>
            <div
              style={{
                padding: 14,
                background: 'var(--surface-muted)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 12 }}>
                <strong>将读取的已勾选标签页（{selectedTabs.length} 个）：</strong>{' '}
                {selectedTabs.map((t) => `${t.title} (${t.documentVersion})`).join('、') ||
                  '未勾选（将默认读取前 3 个打开的标签页）'}
              </div>
              <div className="card" style={{ fontSize: 12 }}>
                <div>
                  <strong>权限与外发透明声明：</strong>仅采集可见正文与表格，自动剥离输入框、Cookie 与敏感 URL 参数。页面跳转后授权立即失效。
                </div>
                <div className="muted">
                  当前模型：{settings?.mode === 'byok' ? `BYOK (${settings.modelId})` : '内置离线确定性引擎 (Fixture)'} · 单次上限 10 次调用 / 120 秒
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button className="btn" onClick={() => setCmdkOpen(false)}>
                  取消
                </button>
                <button className="btn btn-primary" onClick={() => void handleStartNewTask()}>
                  确认授权并开始执行
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Settings & BYOK Modal */}
      {settingsOpen && (
        <div className="modal-backdrop" onClick={() => setSettingsOpen(false)}>
          <form
            className="modal-box"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSaveSettings(e)}
          >
            <div style={{ padding: 14, borderBottom: '1px solid var(--border)', fontWeight: 700 }}>
              ⚙ Intra 模型（BYOK）与本机运行时设置
            </div>
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="field-row">
                <span>模型运行模式</span>
                <select
                  className="num-input"
                  style={{ width: 240, textAlign: 'left' }}
                  value={settingsMode}
                  onChange={(e) => setSettingsMode(e.target.value as 'fixture' | 'byok')}
                >
                  <option value="fixture">离线基准提取引擎（无需 API Key）</option>
                  <option value="byok">BYOK 云端/本地大模型（OpenAI 兼容）</option>
                </select>
              </div>

              {settingsMode === 'byok' && (
                <>
                  <div className="field-row">
                    <span>API Base URL</span>
                    <input
                      className="num-input"
                      style={{ width: 310, textAlign: 'left' }}
                      value={settingsBaseUrl}
                      onChange={(e) => setSettingsBaseUrl(e.target.value)}
                      placeholder="https://api.openai.com/v1 或 http://127.0.0.1:11434/v1"
                    />
                  </div>
                  <div className="field-row">
                    <span>模型名称 (Model ID)</span>
                    <input
                      className="num-input"
                      style={{ width: 310, textAlign: 'left' }}
                      value={settingsModelId}
                      onChange={(e) => setSettingsModelId(e.target.value)}
                      placeholder="gpt-4o-mini / gemini-2.5-flash / deepseek-chat"
                    />
                  </div>
                  <div className="field-row">
                    <span>API Key（存入 macOS 钥匙串）</span>
                    <input
                      type="password"
                      className="num-input"
                      style={{ width: 310, textAlign: 'left' }}
                      value={settingsApiKey}
                      onChange={(e) => setSettingsApiKey(e.target.value)}
                      placeholder={settings?.hasApiKey ? '已加密保存（留空保持不变）' : 'sk-...'}
                    />
                  </div>
                </>
              )}

              <div className="card">
                <div style={{ fontWeight: 600 }}>本机受限 IPC Socket 路径（供 @intra/sdk 接入）</div>
                <code className="muted" style={{ wordBreak: 'break-all' }}>
                  {settings?.ipcSocketPath}
                </code>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setSettingsOpen(false)}>
                  关闭
                </button>
                <button type="submit" className="btn btn-primary">
                  保存配置
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}
