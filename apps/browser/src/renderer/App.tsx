import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Compass,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Layers,
  Loader2,
  Lock,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Plus,
  Quote,
  RotateCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Artifact,
  ComparePlansConstraints,
  Evidence,
  Run,
  RuntimeEvent,
  TaskTemplate,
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

const QUICK_SITES = [
  { name: 'GitHub Trending', domain: 'github.com/trending', url: 'https://github.com/trending', icon: 'GH' },
  { name: 'Hacker News', domain: 'news.ycombinator.com', url: 'https://news.ycombinator.com', icon: 'HN' },
  { name: 'Wikipedia', domain: 'zh.wikipedia.org', url: 'https://zh.wikipedia.org', icon: 'W' },
  { name: 'MDN Web Docs', domain: 'developer.mozilla.org', url: 'https://developer.mozilla.org', icon: 'M' },
  { name: 'Product Hunt', domain: 'producthunt.com', url: 'https://www.producthunt.com', icon: 'PH' },
  { name: 'V2EX 技术社区', domain: 'v2ex.com', url: 'https://www.v2ex.com', icon: 'V2' },
];

interface ReadableTimelineStep {
  key: string;
  title: string;
  subtitle: string;
  time: string;
  tone: 'ok' | 'running' | 'warn' | 'err';
}

function formatReadableTimeline(events: RuntimeEvent[]): ReadableTimelineStep[] {
  const items: ReadableTimelineStep[] = [];
  const stepMap = new Map<string, number>();

  for (const ev of events) {
    const time = new Date(ev.timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const p = ev.payload ?? {};

    if (ev.type === 'run.status_changed') {
      const st = String(p.status);
      if (st === 'planning') {
        items.push({
          key: `ev_${ev.seq}`,
          title: '主 Agent 拆解任务目标',
          subtitle: '校验已选标签页只读授权与模型调用预算',
          time,
          tone: 'ok',
        });
      } else if (st === 'paused') {
        items.push({
          key: `ev_${ev.seq}`,
          title: '任务已暂停',
          subtitle: '已保存当前检查点，等待用户继续或修改条件',
          time,
          tone: 'warn',
        });
      } else if (st === 'cancelled') {
        items.push({
          key: `ev_${ev.seq}`,
          title: '用户终止了本次运行',
          subtitle: '已向所有并行工作单元发送中止信号',
          time,
          tone: 'err',
        });
      }
      continue;
    }

    if (ev.type === 'step.started' || ev.type === 'step.succeeded' || ev.type === 'step.failed') {
      const stepId = String(p.stepId ?? ev.seq);
      const kind = String(p.kind ?? '');
      const sourceTitle = String(p.sourceTitle ?? p.sourceId ?? '当前页面');

      let title = '执行步骤';
      let subtitle = sourceTitle;
      if (kind === 'capture') {
        title = ev.type === 'step.started' ? '读取页面可见正文' : '完成页面快照采集';
        subtitle = sourceTitle;
      } else if (kind === 'extract') {
        title = ev.type === 'step.started' ? '提炼关键事实与原文引文' : '完成事实与引文提取';
        subtitle = sourceTitle;
      } else if (kind === 'summarize' || kind === 'calculate') {
        title = '交叉核验与生成结构化报告';
        subtitle = '绑定原文证据锚点并生成对比矩阵';
      }

      const tone: ReadableTimelineStep['tone'] =
        ev.type === 'step.failed' ? 'err' : ev.type === 'step.succeeded' ? 'ok' : 'running';

      const existingIdx = stepMap.get(stepId);
      if (existingIdx !== undefined && items[existingIdx]) {
        items[existingIdx] = {
          key: `step_${stepId}`,
          title: ev.type === 'step.failed' ? `${title}失败` : title,
          subtitle,
          time,
          tone,
        };
      } else {
        stepMap.set(stepId, items.length);
        items.push({ key: `step_${stepId}`, title, subtitle, time, tone });
      }
      continue;
    }

    if (ev.type === 'permission.denied') {
      items.push({
        key: `ev_${ev.seq}`,
        title: '安全与权限网关拦截',
        subtitle:
          p.reason === 'prompt_injection_ignored'
            ? `已忽略「${String(p.sourceId)}」中的网页诱导指令`
            : `页面「${String(p.sourceId)}」已发生跳转，旧版本授权自动失效`,
        time,
        tone: 'warn',
      });
    } else if (ev.type === 'budget.exceeded') {
      items.push({
        key: `ev_${ev.seq}`,
        title: '触达模型调用预算上限',
        subtitle: '已停止派发额外请求，保留已完成部分',
        time,
        tone: 'warn',
      });
    } else if (ev.type === 'artifact.created') {
      items.push({
        key: `ev_${ev.seq}`,
        title: '交付可溯源成果报告',
        subtitle:
          p.scope === 'all_selected_sources'
            ? '全部选中网页均已完成核对'
            : '部分网页可用，已生成限定范围结论',
        time,
        tone: 'ok',
      });
    }
  }

  return items;
}

export function App() {
  const [tabs, setTabs] = useState<BrowserTabInfo[]>([]);
  const [surface, setSurface] = useState<ActiveSurface | null>(null);
  const [addressInput, setAddressInput] = useState('');
  const [startComposerInput, setStartComposerInput] = useState('');

  // Dual-state panels: hidden in clean Browse Mode, open in Task Mode
  const [showDispatchLeft, setShowDispatchLeft] = useState(false);
  const [showWaypointRight, setShowWaypointRight] = useState(false);

  // Tasks & Runs
  const [taskEntries, setTaskEntries] = useState<TaskListEntry[]>([]);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeArtifact, setActiveArtifact] = useState<Artifact | null>(null);
  const [runEvents, setRunEvents] = useState<RuntimeEvent[]>([]);
  const [showRawEvents, setShowRawEvents] = useState(false);
  const [inspectedEvidence, setInspectedEvidence] = useState<{
    evidence: Evidence;
    contextNote?: string;
  } | null>(null);

  // General task dimensions + optional plan-comparison constraints
  const [dimensions, setDimensions] = useState<string[]>([
    '核心定位',
    '关键能力与亮点',
    '限制与注意事项',
  ]);
  const [newDimInput, setNewDimInput] = useState('');
  const [seats, setSeats] = useState(12);
  const [budgetCny, setBudgetCny] = useState(1200);
  const [billing, setBilling] = useState<'monthly' | 'annual' | 'any'>('monthly');
  const [requireGuests, setRequireGuests] = useState(true);

  // Command palette (⌘K)
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [cmdkGoal, setCmdkGoal] = useState('');
  const [cmdkTemplate, setCmdkTemplate] = useState<'auto' | TaskTemplate>('auto');

  // Settings & Developer drawer
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'model' | 'dev'>('model');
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

  const refreshTasks = useCallback(
    async (selectTaskId?: string, selectRunId?: string) => {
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
          if (targetRun.constraints.dimensions && targetRun.constraints.dimensions.length > 0) {
            setDimensions(targetRun.constraints.dimensions);
          }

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
    },
    [activeRunId, activeTaskId],
  );

  useEffect(() => {
    void (async () => {
      const init = await window.intra.tabs.list();
      setTabs(init.tabs);
      if (init.activeTabId) {
        setSurface({ kind: 'web', tabId: init.activeTabId });
        const active = init.tabs.find((t) => t.id === init.activeTabId);
        if (active) setAddressInput(active.isNewTab ? '' : active.url);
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
          if (found) setAddressInput(found.isNewTab ? '' : found.url);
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
      showToast('收到外部 Agent (@intra/sdk) 委托请求，请在右侧 Waypoint 审批');
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdkOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 't') {
        e.preventDefault();
        void window.intra.tabs.create();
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

  const activeWebTab = useMemo(
    () => (surface?.kind === 'web' ? tabs.find((t) => t.id === surface.tabId) ?? null : null),
    [surface, tabs],
  );

  const realWebTabs = useMemo(() => tabs.filter((t) => !t.isNewTab), [tabs]);
  const selectedTabs = useMemo(() => realWebTabs.filter((t) => t.selectedForTask), [realWebTabs]);

  // Keep native WebContentsView geometry synced; hide whenever on Start Page, Task View, or Modal
  const syncWebViewBounds = useCallback(() => {
    const el = viewportRef.current;
    const isRealWebVisible =
      surface?.kind === 'web' &&
      Boolean(activeWebTab && !activeWebTab.isNewTab) &&
      !cmdkOpen &&
      !settingsOpen &&
      Boolean(el);

    if (!el || !isRealWebVisible) {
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
  }, [activeWebTab, cmdkOpen, settingsOpen, surface]);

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

  const currentTaskEntry = useMemo(
    () => taskEntries.find((e) => e.task.id === activeTaskId) ?? null,
    [activeTaskId, taskEntries],
  );

  const currentRun: Run | null = useMemo(
    () =>
      currentTaskEntry?.runs.find((r) => r.id === activeRunId) ??
      currentTaskEntry?.runs.at(-1) ??
      null,
    [activeRunId, currentTaskEntry],
  );

  const timelineSteps = useMemo(() => formatReadableTimeline(runEvents), [runEvents]);

  const isRunning =
    currentRun?.status === 'running' ||
    currentRun?.status === 'planning' ||
    currentRun?.status === 'verifying';

  const switchToWebTab = async (tabId: string) => {
    setSurface({ kind: 'web', tabId });
    await window.intra.tabs.activate(tabId);
    const t = tabs.find((x) => x.id === tabId);
    if (t) setAddressInput(t.isNewTab ? '' : t.url);
  };

  const switchToTaskTab = async (taskId: string, runId?: string) => {
    await window.intra.tabs.activate(null);
    setSurface({ kind: 'task', taskId });
    setShowDispatchLeft(true);
    setShowWaypointRight(true);
    await refreshTasks(taskId, runId);
  };

  const navigateOrDispatchInput = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;

    const isExplicitUrl =
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('file://') ||
      /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(\/.*)?$/.test(trimmed);

    // If user has open webpages and types a natural-language task instruction, open task confirmation
    const looksLikeTask = !isExplicitUrl && realWebTabs.length > 0 && trimmed.length >= 8 && /(对比|总结|分析|提取|挑选|调研|比较|梳理|查|帮我)/.test(trimmed);

    if (looksLikeTask) {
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

  const handleDispatchTask = async () => {
    const candidateTabs =
      selectedTabs.length > 0
        ? selectedTabs
        : activeWebTab && !activeWebTab.isNewTab
          ? [activeWebTab]
          : realWebTabs.slice(0, 5);

    if (candidateTabs.length === 0) {
      showToast('请先打开至少 1 个网页，再向 Intra 派发任务');
      return;
    }

    const finalGoal =
      cmdkGoal.trim() ||
      (candidateTabs.length > 1
        ? `横向对比这 ${candidateTabs.length} 个页面的核心定位、关键能力与注意事项`
        : `提炼「${candidateTabs[0]?.title}」的核心要点与关键证据`);

    const constraints: ComparePlansConstraints = {
      seats,
      monthly_budget_cny: budgetCny,
      billing,
      required_features: requireGuests ? ['guests'] : [],
      dimensions,
    };

    try {
      setCmdkOpen(false);
      setShowDispatchLeft(true);
      setShowWaypointRight(true);
      setInspectedEvidence(null);

      const { taskId, runId } = await window.intra.tasks.createFromSelectedTabs({
        goal: finalGoal,
        template: cmdkTemplate === 'auto' ? undefined : cmdkTemplate,
        tabIds: candidateTabs.map((t) => t.id),
        constraints,
      });

      await window.intra.tabs.activate(null);
      setSurface({ kind: 'task', taskId });
      await refreshTasks(taskId, runId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建任务失败');
    }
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
        dimensions,
      },
      reuseFacts,
    });
    await switchToTaskTab(activeTaskId, runId);
    showToast(reuseFacts ? '已基于现有事实快速更新版本（0 模型调用）' : '已重新读取网页并生成新版本');
  };

  const handleInspectEvidence = async (evidenceIds: string[], contextNote?: string) => {
    const firstId = evidenceIds[0];
    if (!firstId) {
      showToast('该条目暂无原文引文锚点');
      return;
    }
    try {
      const ev = await window.intra.evidence.get(firstId);
      setInspectedEvidence({ evidence: ev, contextNote });
    } catch {
      showToast('读取证据摘录失败');
    }
  };

  const handleJumpToQuote = async () => {
    if (!inspectedEvidence) return;
    const { sourceId, locator } = inspectedEvidence.evidence;
    setSurface({ kind: 'web', tabId: sourceId });
    const found = await window.intra.tabs.focusQuote(sourceId, locator.exactText);
    showToast(found ? '已在原网页中定位并高亮证据段落' : '已切换至来源标签页');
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
      updated.mode === 'byok' ? `已启用模型：${updated.modelId}` : '已切换为本地离线提取引擎',
    );
  };

  return (
    <div className="app-shell">
      {/* 1. Top macOS Tab Strip */}
      <div className="tab-bar">
        {tabs.map((tab) => {
          const isActive = surface?.kind === 'web' && surface.tabId === tab.id;
          return (
            <div
              key={tab.id}
              className={`tab-pill ${isActive ? 'active' : ''}`}
              onClick={() => void switchToWebTab(tab.id)}
            >
              {tab.isLoading ? (
                <Loader2 size={13} className="spin" style={{ flexShrink: 0, color: 'var(--brand)' }} />
              ) : tab.isNewTab ? (
                <Compass size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
              ) : tab.faviconUrl ? (
                <img src={tab.faviconUrl} alt="" className="tab-favicon" />
              ) : (
                <Globe size={13} style={{ flexShrink: 0, opacity: 0.65 }} />
              )}

              <span className="tab-label">{tab.title || '新标签页'}</span>

              {tab.selectedForTask && (
                <span className="tab-context-dot" title="已加入任务上下文" />
              )}

              <button
                className="tab-close-btn"
                title="关闭标签页"
                onClick={(e) => {
                  e.stopPropagation();
                  void window.intra.tabs.close(tab.id);
                }}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}

        <button
          className="icon-btn"
          style={{ width: 28, height: 28, flexShrink: 0 }}
          title="新建标签页 (⌘T)"
          onClick={() => void window.intra.tabs.create()}
        >
          <Plus size={15} />
        </button>

        {currentTaskEntry && (
          <div
            className={`tab-pill task-pill ${
              surface?.kind === 'task' && surface.taskId === currentTaskEntry.task.id
                ? 'active'
                : ''
            }`}
            onClick={() => void switchToTaskTab(currentTaskEntry.task.id)}
          >
            <Sparkles size={13} style={{ flexShrink: 0 }} />
            <span className="tab-label" style={{ maxWidth: 160 }}>
              {currentTaskEntry.task.goal}
            </span>
            {currentRun && (
              <span style={{ fontSize: 11, opacity: 0.8 }}>v{currentRun.version}</span>
            )}
          </div>
        )}
      </div>

      {/* 2. Unified Browser Toolbar */}
      <div className="toolbar">
        <div className="nav-group">
          <button
            className="icon-btn"
            disabled={!activeWebTab?.canGoBack}
            onClick={() => activeWebTab && void window.intra.tabs.goBack(activeWebTab.id)}
            title="后退"
          >
            <ArrowLeft size={15} />
          </button>
          <button
            className="icon-btn"
            disabled={!activeWebTab?.canGoForward}
            onClick={() => activeWebTab && void window.intra.tabs.goForward(activeWebTab.id)}
            title="前进"
          >
            <ArrowRight size={15} />
          </button>
          <button
            className="icon-btn"
            disabled={!activeWebTab || activeWebTab.isNewTab}
            onClick={() => activeWebTab && void window.intra.tabs.reload(activeWebTab.id)}
            title="刷新当前页"
          >
            <RotateCw size={14} className={activeWebTab?.isLoading ? 'spin' : ''} />
          </button>
        </div>

        <form
          className="omnibox"
          onSubmit={(e) => {
            e.preventDefault();
            void navigateOrDispatchInput(addressInput);
          }}
        >
          {surface?.kind === 'task' ? (
            <Sparkles size={14} style={{ color: 'var(--brand-strong)', flexShrink: 0 }} />
          ) : activeWebTab?.isNewTab ? (
            <Search size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          ) : activeWebTab?.url.startsWith('https://') ? (
            <Lock size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          ) : (
            <Globe size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          )}

          <input
            className="omnibox-input"
            value={
              surface?.kind === 'task'
                ? `${currentTaskEntry?.task.goal ?? '任务工作区'}`
                : addressInput
            }
            readOnly={surface?.kind === 'task'}
            onChange={(e) => setAddressInput(e.target.value)}
            placeholder="搜索或输入网址，或按 ⌘K 把打开的网页交给 Intra…"
          />

          {/* In-omnibox 1-click "Include current webpage in task" button */}
          {surface?.kind === 'web' && activeWebTab && !activeWebTab.isNewTab && (
            <button
              type="button"
              className={`context-chip ${activeWebTab.selectedForTask ? 'selected' : ''}`}
              onClick={() => void window.intra.tabs.toggleSelected(activeWebTab.id)}
              title="将此标签页加入/移出跨网页任务上下文"
            >
              {activeWebTab.selectedForTask ? (
                <>
                  <Check size={12} />
                  <span>已选入任务</span>
                </>
              ) : (
                <>
                  <Plus size={12} />
                  <span>选入任务</span>
                </>
              )}
            </button>
          )}
        </form>

        {/* Primary Task Dispatch Button */}
        <button
          className={`dispatch-trigger ${selectedTabs.length > 0 ? 'has-selection' : ''}`}
          onClick={() => setCmdkOpen(true)}
          title="向 Intra 派发跨网页任务 (⌘K)"
        >
          <Sparkles size={13.5} style={{ color: 'var(--brand-strong)' }} />
          <span>{selectedTabs.length > 0 ? `派活 (${selectedTabs.length} 页)` : '派活'}</span>
          <span className="kbd">⌘K</span>
        </button>

        {/* Clean Dual-Panel & Settings Icons */}
        <div className="nav-group">
          <button
            className={`icon-btn ${showDispatchLeft ? 'active' : ''}`}
            onClick={() => setShowDispatchLeft((v) => !v)}
            title="切换左侧调度台"
          >
            <PanelLeft size={16} />
          </button>
          <button
            className={`icon-btn ${showWaypointRight ? 'active' : ''}`}
            onClick={() => setShowWaypointRight((v) => !v)}
            title="切换右侧 Waypoint 运行轨迹与介入面板"
            style={{ position: 'relative' }}
          >
            <PanelRight size={16} />
            {(isRunning || pendingApproval) && (
              <span
                className="pulse-dot"
                style={{
                  position: 'absolute',
                  top: 5,
                  right: 5,
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: pendingApproval ? 'var(--warning)' : 'var(--brand)',
                }}
              />
            )}
          </button>
          <button
            className="icon-btn"
            onClick={() => setSettingsOpen(true)}
            title="模型配置 (BYOK) 与设置"
          >
            <SlidersHorizontal size={15} />
          </button>
        </div>

        {activeWebTab?.isLoading && <div className="loading-line" />}
      </div>

      {/* 3. Main Workspace Body */}
      <div className="workspace-body">
        {/* LEFT COLUMN: 调度台 (Adaptive General Task Dispatch) */}
        {showDispatchLeft && (
          <aside className="side-panel side-left">
            <div className="panel-header">
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Layers size={13} />
                <span>调度台</span>
              </span>
              <button
                className="icon-btn"
                style={{ width: 24, height: 24 }}
                onClick={() => setShowDispatchLeft(false)}
              >
                <X size={14} />
              </button>
            </div>

            {/* Context Webpages */}
            <div className="panel-section">
              <div className="section-label">
                <span>上下文网页 ({selectedTabs.length || realWebTabs.length})</span>
                <button
                  className="context-chip selected"
                  onClick={() => setCmdkOpen(true)}
                >
                  <Sparkles size={11} />
                  <span>新任务</span>
                </button>
              </div>
              {realWebTabs.length === 0 ? (
                <p className="muted">打开任意网页后，即可在这里勾选并交给 Intra 并行查证。</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {realWebTabs.map((t) => (
                    <div
                      key={t.id}
                      onClick={() => void window.intra.tabs.toggleSelected(t.id)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '6px 8px',
                        borderRadius: 7,
                        background: t.selectedForTask ? 'var(--brand-soft)' : 'var(--surface-subtle)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={t.selectedForTask}
                        onChange={() => {}}
                        style={{ accentColor: 'var(--brand-strong)' }}
                      />
                      {t.faviconUrl ? (
                        <img src={t.faviconUrl} alt="" className="tab-favicon" />
                      ) : (
                        <Globe size={13} style={{ flexShrink: 0, opacity: 0.6 }} />
                      )}
                      <span
                        style={{
                          flex: 1,
                          fontSize: 12,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {t.title}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Adaptive Parameters: Dynamic Dimensions for Web Research OR Rules Calculator for Plan Comparison */}
            {currentTaskEntry && currentRun && (
              <div className="panel-section">
                {currentTaskEntry.task.template === 'web_research.v1' ? (
                  <>
                    <div className="section-label">
                      <span>调研对比维度</span>
                      <span className="badge badge-neutral">跨页调研</span>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {dimensions.map((dim) => (
                        <span
                          key={dim}
                          className="badge badge-ok"
                          style={{ padding: '3px 8px', gap: 5 }}
                        >
                          <span>{dim}</span>
                          {dimensions.length > 1 && (
                            <X
                              size={11}
                              style={{ cursor: 'pointer' }}
                              onClick={() =>
                                setDimensions((prev) => prev.filter((d) => d !== dim))
                              }
                            />
                          )}
                        </span>
                      ))}
                    </div>
                    <form
                      style={{ display: 'flex', gap: 6 }}
                      onSubmit={(e) => {
                        e.preventDefault();
                        const val = newDimInput.trim();
                        if (val && !dimensions.includes(val)) {
                          setDimensions((prev) => [...prev, val]);
                          setNewDimInput('');
                        }
                      }}
                    >
                      <input
                        className="input-box"
                        style={{ flex: 1 }}
                        value={newDimInput}
                        onChange={(e) => setNewDimInput(e.target.value)}
                        placeholder="添加关注维度…"
                      />
                      <button type="submit" className="btn" style={{ padding: '0 9px' }}>
                        添加
                      </button>
                    </form>
                    <button
                      className="btn btn-primary"
                      style={{ width: '100%' }}
                      onClick={() => void handleRerun(false)}
                    >
                      按当前维度重新提炼
                    </button>
                  </>
                ) : (
                  <>
                    <div className="section-label">
                      <span>方案测算约束</span>
                      {currentRun.usage.modelCalls === 0 && (
                        <span className="badge badge-ok">0 模型调用</span>
                      )}
                    </div>
                    <div className="field-row">
                      <span className="muted">团队席位</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button
                          className="btn"
                          style={{ width: 26, height: 26, padding: 0 }}
                          onClick={() => setSeats((s) => Math.max(1, s - 1))}
                        >
                          -
                        </button>
                        <input
                          type="number"
                          className="input-box"
                          style={{ width: 52, textAlign: 'center' }}
                          value={seats}
                          min={1}
                          onChange={(e) => setSeats(Math.max(1, Number(e.target.value) || 1))}
                        />
                        <button
                          className="btn"
                          style={{ width: 26, height: 26, padding: 0 }}
                          onClick={() => setSeats((s) => s + 1)}
                        >
                          +
                        </button>
                      </div>
                    </div>
                    <div className="field-row">
                      <span className="muted">月预算 (元)</span>
                      <input
                        type="number"
                        className="input-box"
                        style={{ width: 92, textAlign: 'right' }}
                        value={budgetCny}
                        step={50}
                        onChange={(e) => setBudgetCny(Math.max(50, Number(e.target.value) || 50))}
                      />
                    </div>
                    <div className="field-row">
                      <span className="muted">付款周期</span>
                      <select
                        className="input-box"
                        value={billing}
                        onChange={(e) =>
                          setBilling(e.target.value as 'monthly' | 'annual' | 'any')
                        }
                      >
                        <option value="monthly">必须月付</option>
                        <option value="annual">按年付费</option>
                        <option value="any">周期不限</option>
                      </select>
                    </div>
                    <div className="field-row">
                      <span className="muted">必备：支持访客</span>
                      <input
                        type="checkbox"
                        checked={requireGuests}
                        onChange={(e) => setRequireGuests(e.target.checked)}
                        style={{ accentColor: 'var(--brand-strong)' }}
                      />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <button className="btn btn-primary" onClick={() => void handleRerun(true)}>
                        复用事实重算
                      </button>
                      <button className="btn" onClick={() => void handleRerun(false)}>
                        重读网页
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Saved Tasks History */}
            <div className="panel-section">
              <div className="section-label">
                <span>最近任务</span>
                <span className="muted">{taskEntries.length}</span>
              </div>
              {taskEntries.length === 0 ? (
                <p className="muted">尚无任务记录。</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {taskEntries.map((entry) => (
                    <div
                      key={entry.task.id}
                      style={{
                        padding: '8px 9px',
                        borderRadius: 8,
                        background:
                          entry.task.id === activeTaskId
                            ? 'var(--brand-soft)'
                            : 'var(--surface-subtle)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <div
                        style={{ minWidth: 0, flex: 1, cursor: 'pointer' }}
                        onClick={() => void switchToTaskTab(entry.task.id)}
                      >
                        <div
                          style={{
                            fontWeight: 500,
                            fontSize: 12,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {entry.task.goal}
                        </div>
                        <div className="muted" style={{ fontSize: 11 }}>
                          {entry.task.sources.length} 页 · {entry.runs.length} 个版本
                        </div>
                      </div>
                      <button
                        className="icon-btn"
                        style={{ width: 24, height: 24, flexShrink: 0 }}
                        title="删除任务与本地快照"
                        onClick={async () => {
                          await window.intra.tasks.delete(entry.task.id);
                          await refreshTasks();
                          if (surface?.kind === 'task' && surface.taskId === entry.task.id) {
                            const firstTab = tabs[0];
                            if (firstTab) await switchToWebTab(firstTab.id);
                          }
                          showToast('已删除任务并清理本地快照');
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}

        {/* CENTER STAGE: Start Page OR Live WebContentsView OR Task Deliverable */}
        <main className="center-stage">
          {surface?.kind === 'web' && !activeWebTab?.isNewTab && currentTaskEntry && (
            <div className="return-task-banner">
              <span>正在浏览来源网页 · 任何跳转都会自动更新文档版本并保护授权边界</span>
              <button
                className="btn btn-primary"
                style={{ height: 26, padding: '0 10px' }}
                onClick={() => void switchToTaskTab(currentTaskEntry.task.id)}
              >
                <span>返回任务报告</span>
                <ArrowUpRight size={13} />
              </button>
            </div>
          )}

          {/* CASE A: Intra Start Page (intra://newtab) */}
          {surface?.kind === 'web' && activeWebTab?.isNewTab && (
            <div className="start-page">
              <div className="start-container">
                <div className="start-brand">
                  <div className="brand-logo">
                    <Sparkles size={20} />
                  </div>
                  <h1 style={{ fontSize: 24, fontWeight: 700, letterSpacing: '-0.02em' }}>
                    Intra
                  </h1>
                  <p style={{ color: 'var(--text-secondary)', fontSize: 13.5 }}>
                    正常浏览网页，随时按 <span className="kbd">⌘K</span> 把打开的标签页交给 Agent 并行查证与溯源
                  </p>
                </div>

                {/* Unified Start Omnibox */}
                <form
                  className="start-composer"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void navigateOrDispatchInput(startComposerInput);
                    setStartComposerInput('');
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Search size={17} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                    <input
                      autoFocus
                      className="start-input"
                      value={startComposerInput}
                      onChange={(e) => setStartComposerInput(e.target.value)}
                      placeholder={
                        realWebTabs.length > 0
                          ? `输入网址搜索，或直接向已打开的 ${realWebTabs.length} 个网页下达任务…`
                          : '输入网址或搜索词开始上网（例如 github.com、linear.app）…'
                      }
                    />
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginTop: 12,
                      paddingTop: 10,
                      borderTop: '1px solid var(--border)',
                    }}
                  >
                    <span className="muted" style={{ fontSize: 11.5 }}>
                      {settings?.mode === 'byok'
                        ? `当前模型：${settings.modelId}`
                        : '本地运行时就绪 · 可在右上角设置接入任意 OpenAI / Gemini / Ollama 模型'}
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {realWebTabs.length > 0 && (
                        <button
                          type="button"
                          className="context-chip selected"
                          onClick={() => {
                            if (startComposerInput.trim()) setCmdkGoal(startComposerInput.trim());
                            setCmdkOpen(true);
                          }}
                        >
                          <Sparkles size={11.5} />
                          <span>对已开网页派活</span>
                        </button>
                      )}
                      <button type="submit" className="btn btn-primary" style={{ height: 27 }}>
                        前往
                      </button>
                    </div>
                  </div>
                </form>

                {/* Quick Real Sites */}
                <div>
                  <div
                    className="muted"
                    style={{ fontSize: 11.5, fontWeight: 600, marginBottom: 10 }}
                  >
                    快速访问
                  </div>
                  <div className="quick-grid">
                    {QUICK_SITES.map((site) => (
                      <button
                        key={site.url}
                        className="quick-card"
                        onClick={() =>
                          activeWebTab && void window.intra.tabs.navigate(activeWebTab.id, site.url)
                        }
                      >
                        <div className="quick-icon">{site.icon}</div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{site.name}</div>
                          <div
                            className="muted"
                            style={{
                              fontSize: 11,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {site.domain}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Recent Tasks on Start Page */}
                {taskEntries.length > 0 && (
                  <div>
                    <div
                      className="muted"
                      style={{ fontSize: 11.5, fontWeight: 600, marginBottom: 10 }}
                    >
                      继续之前的工作
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {taskEntries.slice(0, 3).map((entry) => (
                        <button
                          key={entry.task.id}
                          className="quick-card"
                          style={{ justifyContent: 'space-between' }}
                          onClick={() => void switchToTaskTab(entry.task.id)}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                            <Sparkles size={15} style={{ color: 'var(--brand-strong)', flexShrink: 0 }} />
                            <span
                              style={{
                                fontWeight: 500,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {entry.task.goal}
                            </span>
                          </div>
                          <span className="badge badge-neutral" style={{ flexShrink: 0 }}>
                            {entry.task.sources.length} 页 · v{entry.runs.length}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* CASE B: Live WebContentsView Mount Slot */}
          <div
            ref={viewportRef}
            className="web-viewport-slot"
            style={{
              display:
                surface?.kind === 'web' && activeWebTab && !activeWebTab.isNewTab
                  ? 'block'
                  : 'none',
            }}
          />

          {/* CASE C: Task Deliverable Stage */}
          {surface?.kind === 'task' && currentTaskEntry && (
            <div className="task-stage">
              <div className="task-stage-inner">
                {/* Deliverable Header */}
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
                      <h2 style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' }}>
                        {currentTaskEntry.task.goal}
                      </h2>
                      {currentTaskEntry.runs.map((r) => (
                        <button
                          key={r.id}
                          className={`context-chip ${r.id === currentRun?.id ? 'selected' : ''}`}
                          onClick={() => void refreshTasks(currentTaskEntry.task.id, r.id)}
                        >
                          v{r.version}
                          {r.usage.modelCalls === 0 ? ' · 0调用' : ''}
                        </button>
                      ))}
                    </div>
                    {currentRun && (
                      <p className="muted" style={{ marginTop: 6 }}>
                        已核对 {currentTaskEntry.task.sources.length} 个网页快照 · 本次模型调用{' '}
                        {currentRun.usage.modelCalls} 次
                      </p>
                    )}
                  </div>

                  {activeArtifact && (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        className="btn"
                        onClick={() => {
                          void navigator.clipboard.writeText(activeArtifact.markdown);
                          showToast('已复制 Markdown 报告');
                        }}
                      >
                        <Copy size={13.5} />
                        <span>复制报告</span>
                      </button>
                      <button
                        className="btn btn-primary"
                        onClick={async () => {
                          const res = await window.intra.artifacts.exportMarkdown(activeArtifact.id);
                          if (res.saved) showToast(`已导出至 ${res.filePath}`);
                        }}
                      >
                        <Download size={13.5} />
                        <span>导出 Markdown</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Inline Evidence Drawer (pinned prominently when inspecting a quote) */}
                {inspectedEvidence && (
                  <div
                    className="panel-section"
                    style={{
                      borderColor: 'var(--brand)',
                      background: 'var(--brand-soft)',
                      padding: 14,
                    }}
                  >
                    <div className="field-row">
                      <span
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          fontWeight: 600,
                          color: 'var(--brand-text)',
                        }}
                      >
                        <Quote size={14} />
                        <span>原文证据摘录</span>
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button className="btn btn-primary" onClick={() => void handleJumpToQuote()}>
                          <span>跳回原网页高亮定位</span>
                          <ExternalLink size={12.5} />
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
                        color: 'var(--text)',
                        fontSize: 13,
                      }}
                    >
                      “{inspectedEvidence.evidence.quote}”
                    </blockquote>
                    {inspectedEvidence.contextNote && (
                      <div className="muted">{inspectedEvidence.contextNote}</div>
                    )}
                  </div>
                )}

                {!activeArtifact ? (
                  <div className="panel-section" style={{ padding: 28, alignItems: 'center' }}>
                    <Loader2
                      size={22}
                      className={isRunning ? 'spin' : ''}
                      style={{ color: 'var(--brand-strong)' }}
                    />
                    <strong>
                      {isRunning
                        ? '正在并行读取网页与提炼证据…'
                        : `当前状态：${currentRun?.status ?? '等待执行'}`}
                    </strong>
                    <p className="muted">右侧 Waypoint 面板可实时观察每一步进展或随时暂停接管。</p>
                  </div>
                ) : activeArtifact.researchJson ? (
                  /* ===== RENDERER 1: GENERAL CROSS-WEBPAGE RESEARCH (`web_research.v1`) ===== */
                  <>
                    <div className="panel-section" style={{ padding: 16 }}>
                      <div className="field-row">
                        <span style={{ fontWeight: 600, fontSize: 14.5 }}>
                          {activeArtifact.researchJson.headline}
                        </span>
                        <span className="badge badge-ok">
                          {activeArtifact.researchJson.verified_sources.length} 页已取证
                        </span>
                      </div>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                          gap: 10,
                          marginTop: 4,
                        }}
                      >
                        {activeArtifact.researchJson.pages.map((p) => (
                          <div
                            key={p.source}
                            style={{
                              padding: 12,
                              borderRadius: 9,
                              background: 'var(--surface-subtle)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 6,
                            }}
                          >
                            <div style={{ fontWeight: 600, fontSize: 13 }}>{p.title}</div>
                            <p style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                              {p.overview}
                            </p>
                            {p.overview_evidence_refs.length > 0 && (
                              <div>
                                <button
                                  className="evidence-trigger"
                                  onClick={() =>
                                    void handleInspectEvidence(p.overview_evidence_refs, p.url)
                                  }
                                >
                                  <Quote size={10.5} />
                                  <span>查看原文依据</span>
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Dynamic Multi-Dimension Matrix */}
                    <div className="matrix-card">
                      <table className="matrix-table">
                        <thead>
                          <tr>
                            <th style={{ width: 150 }}>对比维度</th>
                            {activeArtifact.researchJson.pages.map((p) => (
                              <th key={p.source}>{p.title}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {activeArtifact.researchJson.dimensions.map((dim) => (
                            <tr key={dim}>
                              <td style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>
                                {dim}
                              </td>
                              {activeArtifact.researchJson!.pages.map((p) => {
                                const f = p.findings.find((x) => x.dimension === dim);
                                return (
                                  <td key={p.source}>
                                    <div>{f?.summary ?? '—'}</div>
                                    {f && f.evidence_refs.length > 0 && (
                                      <button
                                        className="evidence-trigger"
                                        onClick={() =>
                                          void handleInspectEvidence(
                                            f.evidence_refs,
                                            `来源：${p.title} · 维度：${dim}`,
                                          )
                                        }
                                      >
                                        <Quote size={10.5} />
                                        <span>原文定位</span>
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

                    {activeArtifact.researchJson.unresolved.length > 0 && (
                      <div className="panel-section">
                        <div className="section-label">待进一步核实的问题</div>
                        <ul style={{ paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {activeArtifact.researchJson.unresolved.map((u, i) => (
                            <li key={i}>{u}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                ) : (
                  /* ===== RENDERER 2: DETERMINISTIC PLAN COMPARISON (`compare_plans.v1`) ===== */
                  <>
                    <div
                      className="panel-section"
                      style={{
                        padding: 16,
                        borderColor: activeArtifact.summaryJson.recommendation
                          ? 'var(--brand-border)'
                          : 'var(--border)',
                        background: activeArtifact.summaryJson.recommendation
                          ? 'var(--brand-soft)'
                          : 'var(--surface)',
                      }}
                    >
                      {activeArtifact.summaryJson.recommendation ? (
                        <div className="field-row">
                          <span style={{ fontSize: 15.5, fontWeight: 700, color: 'var(--brand-text)' }}>
                            推荐方案：{activeArtifact.summaryJson.recommendation.source} · ¥
                            {activeArtifact.summaryJson.recommendation.monthly_cny.toLocaleString()} / 月
                          </span>
                          <span className="badge badge-ok">
                            计算公式：{activeArtifact.summaryJson.recommendation.calculation}
                          </span>
                        </div>
                      ) : (
                        <div>
                          <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--warning)' }}>
                            暂无同时满足全部约束的候选方案
                          </div>
                          <p className="muted" style={{ marginTop: 4 }}>
                            可在左侧调度台调整席位或预算后点击「复用事实重算」（无需重新请求大模型）。
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="matrix-card">
                      <table className="matrix-table">
                        <thead>
                          <tr>
                            <th>候选方案</th>
                            <th>计费席位</th>
                            <th>归一化成本</th>
                            <th>计费周期</th>
                            <th>访客权限</th>
                            <th>判断结论</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeArtifact.summaryJson.candidates.map((cand) => (
                            <tr key={cand.source}>
                              <td style={{ fontWeight: 600 }}>{cand.plan_name}</td>
                              <td>{cand.effective_seats} 席</td>
                              <td>
                                <div style={{ fontWeight: 600 }}>
                                  {cand.monthly_cny !== null
                                    ? `¥${cand.monthly_cny.toLocaleString()} / 月`
                                    : cand.annual_cny !== null
                                      ? `¥${cand.annual_cny.toLocaleString()} / 年`
                                      : '未公开'}
                                </div>
                                {cand.evidence_refs.length > 0 && (
                                  <button
                                    className="evidence-trigger"
                                    onClick={() =>
                                      void handleInspectEvidence(
                                        cand.evidence_refs,
                                        `确定性公式：${cand.calculation}`,
                                      )
                                    }
                                  >
                                    <Quote size={10.5} />
                                    <span>核对原文</span>
                                  </button>
                                )}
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

                    {activeArtifact.summaryJson.unresolved.length > 0 && (
                      <div className="panel-section">
                        <div className="section-label">待确认问题清单</div>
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
            </div>
          )}
        </main>

        {/* RIGHT COLUMN: WAYPOINT (Human-Readable Timeline & Intervention) */}
        {showWaypointRight && (
          <aside className="side-panel side-right">
            <div className="panel-header">
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Activity size={13} />
                <span>WAYPOINT · 运行观测</span>
              </span>
              <button
                className="icon-btn"
                style={{ width: 24, height: 24 }}
                onClick={() => setShowWaypointRight(false)}
              >
                <X size={14} />
              </button>
            </div>

            {/* External SDK Approval Card */}
            {pendingApproval && (
              <div
                className="panel-section"
                style={{ borderColor: 'var(--warning)', background: 'var(--warning-soft)' }}
              >
                <div className="section-label" style={{ color: 'var(--warning)' }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <ShieldAlert size={14} />
                    <span>外部 Agent 请求只读委托</span>
                  </span>
                </div>
                <p style={{ fontSize: 12 }}>
                  <strong>{pendingApproval.agentLabel || pendingApproval.agentId}</strong>{' '}
                  请求读取当前已选网页并取回结构化摘要：
                </p>
                <p className="muted">“{pendingApproval.goal}”</p>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="btn btn-primary"
                    style={{ flex: 1 }}
                    onClick={async () => {
                      const id = pendingApproval.approvalId;
                      setPendingApproval(null);
                      await window.intra.externalIpc.respondApproval(id, true);
                      setTimeout(() => void refreshTasks(), 300);
                      showToast('已批准外部 Agent 本次只读访问');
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
                      showToast('已拒绝外部 Agent 请求');
                    }}
                  >
                    拒绝
                  </button>
                </div>
              </div>
            )}

            {/* Status & Human Intervention Controls */}
            <div className="panel-section">
              <div className="section-label">
                <span>执行状态与介入</span>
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
                  {currentRun?.status === 'succeeded'
                    ? '已完成'
                    : currentRun?.status === 'running'
                      ? '并行执行中'
                      : currentRun?.status === 'paused'
                        ? '已暂停'
                        : currentRun?.status === 'cancelled'
                          ? '已终止'
                          : currentRun?.status === 'partial'
                            ? '部分完成'
                            : '空闲'}
                </span>
              </div>

              {currentRun ? (
                <>
                  <div className="field-row">
                    <span className="muted">模型调用额度</span>
                    <span>
                      {currentRun.usage.modelCalls} / {currentRun.budget.maxModelCalls}
                    </span>
                  </div>
                  <div
                    style={{
                      height: 5,
                      borderRadius: 999,
                      background: 'var(--surface-subtle)',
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
                        background: 'var(--brand)',
                      }}
                    />
                  </div>

                  <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                    {currentRun.status === 'paused' ? (
                      <button
                        className="btn btn-primary"
                        style={{ flex: 1 }}
                        onClick={async () => {
                          await window.intra.runs.resume(currentRun.id);
                          await refreshTasks(currentRun.taskId, currentRun.id);
                        }}
                      >
                        <Play size={12.5} />
                        <span>继续</span>
                      </button>
                    ) : (
                      <button
                        className="btn"
                        style={{ flex: 1 }}
                        disabled={!isRunning}
                        onClick={async () => {
                          await window.intra.runs.pause(currentRun.id);
                          await refreshTasks(currentRun.taskId, currentRun.id);
                        }}
                      >
                        <Pause size={12.5} />
                        <span>暂停</span>
                      </button>
                    )}
                    <button
                      className="btn"
                      style={{ flex: 1, color: 'var(--danger)' }}
                      disabled={!isRunning && currentRun.status !== 'paused'}
                      onClick={async () => {
                        await window.intra.runs.cancel(currentRun.id);
                        await refreshTasks(currentRun.taskId, currentRun.id);
                        showToast('已终止当前运行');
                      }}
                    >
                      <Square size={11.5} />
                      <span>终止</span>
                    </button>
                  </div>
                </>
              ) : (
                <p className="muted">当前没有运行中的任务。</p>
              )}
            </div>

            {/* Clean Human-Readable Step Timeline */}
            <div className="panel-section" style={{ flex: 1 }}>
              <div className="section-label">
                <span>协作轨迹</span>
                <span className="muted">{timelineSteps.length} 步</span>
              </div>

              {timelineSteps.length === 0 ? (
                <p className="muted">派发任务后，这里将实时呈现拆解、页面读取与核验轨迹。</p>
              ) : (
                <div className="timeline">
                  {timelineSteps.map((step) => (
                    <div key={step.key} className="timeline-item">
                      <div
                        className={`timeline-dot ${
                          step.tone === 'ok'
                            ? 'ok'
                            : step.tone === 'warn'
                              ? 'warn'
                              : step.tone === 'err'
                                ? 'err'
                                : ''
                        }`}
                      >
                        {step.tone === 'running' ? (
                          <Loader2 size={12} className="spin" />
                        ) : step.tone === 'ok' ? (
                          <CheckCircle2 size={12.5} />
                        ) : (
                          <AlertTriangle size={12} />
                        )}
                      </div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="field-row">
                          <span style={{ fontWeight: 600, fontSize: 12.5 }}>{step.title}</span>
                          <span className="muted" style={{ fontSize: 10.5 }}>
                            {step.time}
                          </span>
                        </div>
                        <div
                          className="muted"
                          style={{
                            fontSize: 11.5,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {step.subtitle}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {runEvents.length > 0 && (
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8, marginTop: 'auto' }}>
                  <button
                    className="muted"
                    style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 11 }}
                    onClick={() => setShowRawEvents((v) => !v)}
                  >
                    {showRawEvents ? '▾ 收起底层协议事件' : '▸ 查看底层协议事件 (Dev)'}
                  </button>
                  {showRawEvents && (
                    <div
                      style={{
                        marginTop: 6,
                        maxHeight: 150,
                        overflowY: 'auto',
                        fontSize: 11,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        color: 'var(--text-secondary)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      {runEvents.map((ev) => (
                        <div key={ev.seq}>
                          #{ev.seq} {ev.type}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* ⌘K Task Composer Modal */}
      {cmdkOpen && (
        <div className="modal-backdrop" onClick={() => setCmdkOpen(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '16px 18px', borderBottom: '1px solid var(--border)' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 10,
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
                  <Sparkles size={15} style={{ color: 'var(--brand-strong)' }} />
                  <span>把打开的网页交给 Intra 协作完成</span>
                </span>
                <select
                  className="input-box"
                  style={{ height: 26, fontSize: 11.5 }}
                  value={cmdkTemplate}
                  onChange={(e) =>
                    setCmdkTemplate(e.target.value as 'auto' | TaskTemplate)
                  }
                >
                  <option value="auto">自动识别任务模式</option>
                  <option value="web_research.v1">通用跨网页调研对比</option>
                  <option value="compare_plans.v1">方案与预算规则测算</option>
                </select>
              </div>
              <input
                autoFocus
                className="input-box"
                style={{ width: '100%', height: 38, fontSize: 13.5 }}
                value={cmdkGoal}
                onChange={(e) => setCmdkGoal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleDispatchTask();
                  }
                }}
                placeholder="例如：对比这几个项目的定位、核心架构与适用场景…"
              />
            </div>

            <div
              style={{
                padding: '14px 18px',
                background: 'var(--surface-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                  选择允许本次任务只读访问的网页：
                </div>
                {realWebTabs.length === 0 ? (
                  <p className="muted">当前还没有打开的网页，请先打开 1–5 个网页标签。</p>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {realWebTabs.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        className={`context-chip ${t.selectedForTask ? 'selected' : ''}`}
                        onClick={() => void window.intra.tabs.toggleSelected(t.id)}
                      >
                        {t.selectedForTask ? <Check size={11.5} /> : <Plus size={11.5} />}
                        <span style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {t.title}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="field-row" style={{ paddingTop: 4 }}>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  仅读取已选页面可见正文，自动剥离输入框与敏感参数
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn" onClick={() => setCmdkOpen(false)}>
                    取消
                  </button>
                  <button
                    className="btn btn-primary"
                    disabled={realWebTabs.length === 0}
                    onClick={() => void handleDispatchTask()}
                  >
                    开始执行
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Settings & Developer Tools Modal */}
      {settingsOpen && (
        <div className="modal-backdrop" onClick={() => setSettingsOpen(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div
              style={{
                padding: '13px 18px',
                borderBottom: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className={`context-chip ${settingsTab === 'model' ? 'selected' : ''}`}
                  onClick={() => setSettingsTab('model')}
                >
                  模型与隐私 (BYOK)
                </button>
                <button
                  className={`context-chip ${settingsTab === 'dev' ? 'selected' : ''}`}
                  onClick={() => setSettingsTab('dev')}
                >
                  开发者与评测
                </button>
              </div>
              <button
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                onClick={() => setSettingsOpen(false)}
              >
                <X size={14} />
              </button>
            </div>

            {settingsTab === 'model' ? (
              <form
                style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 13 }}
                onSubmit={(e) => void handleSaveSettings(e)}
              >
                <div className="field-row">
                  <span>推理引擎模式</span>
                  <select
                    className="input-box"
                    style={{ width: 270 }}
                    value={settingsMode}
                    onChange={(e) => setSettingsMode(e.target.value as 'fixture' | 'byok')}
                  >
                    <option value="fixture">本地离线提取引擎（无需 API Key）</option>
                    <option value="byok">自定义大模型 API (OpenAI / Gemini / Ollama)</option>
                  </select>
                </div>

                {settingsMode === 'byok' && (
                  <>
                    <div className="field-row">
                      <span>API Base URL</span>
                      <input
                        className="input-box"
                        style={{ width: 320 }}
                        value={settingsBaseUrl}
                        onChange={(e) => setSettingsBaseUrl(e.target.value)}
                        placeholder="https://api.openai.com/v1"
                      />
                    </div>
                    <div className="field-row">
                      <span>模型 ID</span>
                      <input
                        className="input-box"
                        style={{ width: 320 }}
                        value={settingsModelId}
                        onChange={(e) => setSettingsModelId(e.target.value)}
                        placeholder="gpt-4o-mini / gemini-2.5-flash / deepseek-chat"
                      />
                    </div>
                    <div className="field-row">
                      <span>API Key（macOS 钥匙串加密）</span>
                      <input
                        type="password"
                        className="input-box"
                        style={{ width: 320 }}
                        value={settingsApiKey}
                        onChange={(e) => setSettingsApiKey(e.target.value)}
                        placeholder={settings?.hasApiKey ? '已安全保存（留空保持不变）' : 'sk-...'}
                      />
                    </div>
                  </>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
                  <button type="button" className="btn" onClick={() => setSettingsOpen(false)}>
                    取消
                  </button>
                  <button type="submit" className="btn btn-primary">
                    保存设置
                  </button>
                </div>
              </form>
            ) : (
              <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="panel-section" style={{ background: 'var(--surface-subtle)' }}>
                  <div style={{ fontWeight: 600 }}>本机外部 Agent 接入 Socket (`@intra/sdk`)</div>
                  <code className="muted" style={{ wordBreak: 'break-all' }}>
                    {settings?.ipcSocketPath}
                  </code>
                  <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                    <button
                      className="btn"
                      onClick={async () => {
                        setSettingsOpen(false);
                        await window.intra.externalIpc.triggerDemoCall();
                      }}
                    >
                      模拟外部 SDK 委托请求
                    </button>
                    <button
                      className="btn"
                      onClick={async () => {
                        setSettingsOpen(false);
                        await window.intra.tabs.openBenchmarkSample();
                        showToast('已打开三张离线基准选型样例页');
                      }}
                    >
                      加载三页基准选型样例
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}
