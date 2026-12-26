import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  FileText,
  Globe,
  Hand,
  KeyRound,
  Lock,
  MessageSquare,
  PanelLeft,
  PanelRight,
  Play,
  Plus,
  RotateCw,
  Search,
  Send,
  Server,
  ShieldAlert,
  ShieldOff,
  Sparkles,
  Square,
  User,
  X,
} from 'lucide-react';
import type {
  ActionStateGraphSnapshot,
  ActivityEvent,
  AgentSessionState,
  Artifact,
  Evidence,
  Run,
  RuntimeEvent,
} from '@intra/runtime';
import type {
  AccessControlStateView,
  AppUpdateCheckResult,
  BrowserTabInfo,
  ModelSettingsView,
  ShellShortcutAction,
  TaskListEntry,
} from '../shared/ipc-types.ts';
import { AgentChatComposerPanel } from '@/components/AgentChatComposerPanel';
import { actionFocusKey, isPageStep } from '@/lib/action-focus';
import { ActionIcon } from './components/ui/action-icon';
import { AgentPlanPanel } from '@/components/AgentPlanPanel';
import { ControlReviewCard } from '@/components/ControlReviewCard';
import { BrowserTaskSpaces } from '@/components/BrowserTaskSpaces';
import { ApprovalPreviewDrawer } from '@/components/ApprovalPreviewDrawer';
import { CompareMatrixView } from '@/components/CompareMatrixView';
import { LeftTabsRail } from '@/components/LeftTabsRail';
import { SettingsModal, type SettingsTab } from '@/components/SettingsModal';
import { StartWordmark } from '@/components/StartWordmark';
import { resolveAgentBrand } from '@/components/ui/agent-brand-logos';
import { useI18n } from '@/i18n/index.tsx';
import {
  classifyStartInput,
  detectPresetId,
  MODEL_PRESETS,
  parseSiteDomain,
  type ActiveSurface,
  type ExternalApprovalEntry,
  type ModelPreset,
} from '@/lib/app-helpers';

import { Button } from '@/components/ui/button';
import { type ChatModel } from '@/components/ui/chat-composer';
import {
  type ResearchSection,
  type ResearchSource,
} from '@/components/ui/deep-research-progress';
import { PermissionRequest } from '@/components/ui/permission-request';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Toaster, toast } from '@/components/ui/toaster';

export function App() {
  const { locale, setLocale, t } = useI18n();
  const [tabs, setTabs] = useState<BrowserTabInfo[]>([]);
  const [surface, setSurface] = useState<ActiveSurface | null>(null);
  const [addressInput, setAddressInput] = useState('');
  const [startInput, setStartInput] = useState('');
  const [startRemoteSuggestions, setStartRemoteSuggestions] = useState<string[]>([]);
  const [startSuggestOpen, setStartSuggestOpen] = useState(false);
  const [startSuggestIndex, setStartSuggestIndex] = useState(-1);
  const startInputRef = useRef<HTMLInputElement>(null);
  const omniboxJustFocusedRef = useRef(false);

  // Debounced Google Search autocomplete for the Start Page search bar
  useEffect(() => {
    const q = startInput.trim();
    if (!q || /^https?:\/\//i.test(q) || /^file:\/\//i.test(q) || /^localhost(?::|\/|$)/i.test(q)) {
      setStartRemoteSuggestions([]);
      setStartSuggestIndex(-1);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void window.intra.tabs
        .suggest(q)
        .then((items) => {
          if (!cancelled) {
            setStartRemoteSuggestions(items);
            setStartSuggestIndex(-1);
          }
        })
        .catch(() => {
          if (!cancelled) setStartRemoteSuggestions([]);
        });
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [startInput]);

  // Chat owns the conversation. Action follows live work from Chat and paired agents.
  const [chatOpen, setChatOpen] = useState(true);
  const [leftSidebarCollapsed, setLeftSidebarCollapsed] = useState(false);
  const [sidebarMode, setSidebarMode] = useState<'plan' | 'lab'>('lab');
  const [refOverlay, setRefOverlay] = useState<{
    tabId: string;
    documentVersion: string;
    safeCount: number;
    lockedCount: number;
  } | null>(null);
  const refOverlayTabId = refOverlay?.tabId;
  const [activePartition, setActivePartition] = useState<'browsing' | 'prod' | 'staging'>('browsing');
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findMatch, setFindMatch] = useState({ active: 0, total: 0 });

  // Tasks & Runs
  const [taskEntries, setTaskEntries] = useState<TaskListEntry[]>([]);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeArtifact, setActiveArtifact] = useState<Artifact | null>(null);
  const [evidenceMap, setEvidenceMap] = useState<Record<string, Evidence>>({});
  const [runEvents, setRunEvents] = useState<RuntimeEvent[]>([]);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [inspectedEvidence, setInspectedEvidence] = useState<{
    evidence: Evidence;
    contextNote?: string;
  } | null>(null);

  // Settings and approvals
  const [settingsPanel, setSettingsPanel] = useState<{ tab: SettingsTab; preset?: ModelPreset } | null>(null);
  const chatVisible = useRef(false);
  chatVisible.current = sidebarMode === 'lab' && chatOpen;
  const [denial, setDenial] = useState<{ sessionId: string; client: string; fields?: number }>();
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [approvalModalOpen, setApprovalModalOpen] = useState(false);
  const [settings, setSettings] = useState<ModelSettingsView | null>(null);
  const settingsOpen = settingsPanel !== null;
  const selectedPresetId = detectPresetId(settings);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateCheckResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);

  // External SDK approval inline in chat
  const [externalApproval, setExternalApproval] = useState<ExternalApprovalEntry | null>(null);
  const [accessControl, setAccessControl] = useState<AccessControlStateView>({
    pendingPairings: [],
    pairedClients: [],
    waitingRequests: [],
    lockedRequests: [],
    activePreview: null,
    deliveryAudits: [],
    activityFeed: [],
    pairClaudeCmd: '',
    pairCursorCmd: '',
  });
  const [agentSession, setAgentSession] = useState<AgentSessionState>({
    sessionId: 'init',
    actor: 'Intra AI',
    goal: '',
    status: 'idle',
    takeoverActive: false,
    steps: [],
    messages: [],
  });
  const [actionGraph, setActionGraph] = useState<ActionStateGraphSnapshot | null>(null);
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  const [activityGap, setActivityGap] = useState(false);
  const activitySeqRef = useRef(0);

  // Unified zero-body event stream: initial load, live push, and seq-based re-sync on any miss.
  useEffect(() => {
    let cancelled = false;
    const MAX_EVENTS = 400;
    const merge = (incoming: ActivityEvent[]) => {
      if (incoming.length === 0) return;
      setActivityEvents((prev) => {
        const seen = new Set(prev.map((e) => e.eventId));
        const next = [...prev, ...incoming.filter((e) => !seen.has(e.eventId))].sort(
          (a, b) => a.seq - b.seq,
        );
        return next.length > MAX_EVENTS ? next.slice(next.length - MAX_EVENTS) : next;
      });
      activitySeqRef.current = Math.max(activitySeqRef.current, ...incoming.map((e) => e.seq));
    };
    const resync = async () => {
      const page = await window.intra.agentSession.getActivityEvents(activitySeqRef.current);
      if (cancelled) return;
      if (page.gap) setActivityGap(true);
      merge(page.events);
    };
    void resync().catch(() => undefined);
    const unsubscribe = window.intra.agentSession.onActivityEvent((event) => {
      if (event.seq > activitySeqRef.current + 1) {
        void resync().catch(() => undefined);
      } else {
        merge([event]);
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  // Refresh the zero-body action graph whenever the agent session changes (steps / status / head).
  useEffect(() => {
    let cancelled = false;
    void window.intra.agentSession
      .getActionGraph()
      .then((graph) => {
        if (!cancelled) setActionGraph(graph);
      })
      .catch(() => {
        if (!cancelled) setActionGraph(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    agentSession.sessionId,
    agentSession.steps.length,
    agentSession.steps[agentSession.steps.length - 1]?.status,
    agentSession.status,
    agentSession.headStepId,
  ]);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const lastSentBoundsRef = useRef<{
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
  } | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const seenPendingIdsRef = useRef<Set<string>>(new Set());

  const refreshTasks = useCallback(
    async (selectTaskId?: string | null, selectRunId?: string) => {
      const list = await window.intra.tasks.list();
      setTaskEntries(list);

      const desiredTaskId = selectTaskId === null ? null : (selectTaskId ?? activeTaskId);
      const targetTask = desiredTaskId
        ? (list.find((e) => e.task.id === desiredTaskId) ?? null)
        : null;

      if (targetTask) {
        setActiveTaskId(targetTask.task.id);
        const targetRun =
          targetTask.runs.find((r) => r.id === (selectRunId ?? activeRunId)) ??
          targetTask.runs.at(-1) ??
          null;

        if (targetRun) {
          setActiveRunId(targetRun.id);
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
    if (!activeArtifact) {
      setEvidenceMap({});
      return;
    }

    const ids = new Set<string>();
    if (activeArtifact.researchJson) {
      for (const p of activeArtifact.researchJson.pages) {
        p.overview_evidence_refs.forEach((id) => ids.add(id));
        for (const f of p.findings) {
          f.evidence_refs.forEach((id) => ids.add(id));
        }
      }
    }
    if (activeArtifact.summaryJson) {
      activeArtifact.summaryJson.recommendation?.evidence_refs.forEach((id) => ids.add(id));
      for (const c of activeArtifact.summaryJson.candidates) {
        c.evidence_refs.forEach((id) => ids.add(id));
      }
    }

    if (ids.size === 0) {
      setEvidenceMap({});
      return;
    }

    let cancelled = false;
    void (async () => {
      const settled = await Promise.allSettled(
        [...ids].map(async (id) => {
          const ev = await window.intra.evidence.get(id);
          return [id, ev] as const;
        }),
      );
      if (cancelled) return;
      const nextMap: Record<string, Evidence> = {};
      for (const item of settled) {
        if (item.status === 'fulfilled') {
          nextMap[item.value[0]] = item.value[1];
        }
      }
      setEvidenceMap(nextMap);
    })();

    return () => {
      cancelled = true;
    };
  }, [activeArtifact]);

  const refreshTasksRef = useRef(refreshTasks);
  useEffect(() => {
    refreshTasksRef.current = refreshTasks;
  }, [refreshTasks]);

  const activePartitionRef = useRef(activePartition);
  useEffect(() => {
    activePartitionRef.current = activePartition;
  }, [activePartition]);

  const switchSpaceRef = useRef<(spaceKey: 'browsing' | 'prod' | 'staging') => Promise<void>>(
    async () => {},
  );
  const shortcutHandlerRef = useRef<(action: ShellShortcutAction) => void>(() => {});

  useEffect(() => {
    const handleControlPlaneUpdate = (
      nextState: AccessControlStateView,
      opts?: { initial?: boolean },
    ) => {
      setAccessControl(nextState);
      const currentIds = [
        ...nextState.pendingPairings.map((p) => p.pairingId),
        ...nextState.waitingRequests.map((r) => r.requestId),
      ];
      const hasNewPending = currentIds.some((id) => !seenPendingIdsRef.current.has(id));
      const hasNewRead = nextState.waitingRequests.some((r) => !seenPendingIdsRef.current.has(r.requestId));
      seenPendingIdsRef.current = new Set(currentIds);
      if (!opts?.initial && hasNewPending) {
        setChatOpen(true);
        // Chat starts with the request summary. Pairings still need the full control plane.
        if (!hasNewRead || !chatVisible.current || nextState.pendingPairings.length) {
          setApprovalModalOpen(true);
        }
      }
    };

    let lastFocusKey: string | undefined;
    const handleSession = (next: AgentSessionState) => {
      setAgentSession(next);
      const key = actionFocusKey(next);
      if (key && key !== lastFocusKey) {
        lastFocusKey = key;
        if (!chatVisible.current) setSidebarMode('plan');
        setChatOpen(true);
      }
    };

    void (async () => {
      const init = await window.intra.tabs.list();
      setTabs(init.tabs);
      if (init.activeTabId) {
        setSurface({ kind: 'web', tabId: init.activeTabId });
        const active = init.tabs.find((t) => t.id === init.activeTabId);
        if (active) setAddressInput(active.isNewTab ? '' : active.url);
      }

      setSettings(await window.intra.settings.get());

      const existing = await window.intra.tasks.list();
      setTaskEntries(existing);

      const cp = await window.intra.accessControl.getState();
      handleControlPlaneUpdate(cp, { initial: true });

      const sess = await window.intra.agentSession.getState();
      handleSession(sess);
    })();

    const unsubTabs = window.intra.tabs.onUpdated(({ tabs: nextTabs, activeTabId }) => {
      setTabs(nextTabs);
      const found = nextTabs.find((tab) => tab.id === activeTabId);
      if (!found) return;
      // Lease and loading updates can arrive on every background operation.
      if (document.activeElement !== addressInputRef.current) {
        setAddressInput(found.isNewTab ? '' : found.url);
      }
      setSurface((prev) =>
        prev?.kind === 'task' || prev?.tabId === found.id ? prev : { kind: 'web', tabId: found.id },
      );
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
        void refreshTasksRef.current(undefined, ev.runId);
      }
    });

    const unsubApproval = window.intra.externalIpc.onApprovalRequired((req) => {
      setExternalApproval({ request: req, decision: null });
      setSidebarMode('lab');
      setChatOpen(true);
    });

    const unsubControlPlane = window.intra.accessControl.onStateUpdated((nextState) => {
      handleControlPlaneUpdate(nextState);
    });

    const unsubAgentSession = window.intra.agentSession.onStateUpdated(handleSession);

    const unsubFindResult = window.intra.tabs.onFindResult((res) => {
      setFindMatch({ active: res.activeMatchOrdinal, total: res.matches });
    });

    const unsubShortcut = window.intra.tabs.onShortcut((action) => {
      shortcutHandlerRef.current(action);
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'j')) {
        e.preventDefault();
        shortcutHandlerRef.current('toggle-chat');
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        shortcutHandlerRef.current('reopen-tab');
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 't') {
        e.preventDefault();
        shortcutHandlerRef.current('new-tab');
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        shortcutHandlerRef.current('close-tab');
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        shortcutHandlerRef.current('focus-address');
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        shortcutHandlerRef.current('toggle-find');
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        shortcutHandlerRef.current('reload-tab');
      } else if ((e.metaKey || e.ctrlKey) && e.key === '[') {
        e.preventDefault();
        shortcutHandlerRef.current('go-back');
      } else if ((e.metaKey || e.ctrlKey) && e.key === ']') {
        e.preventDefault();
        shortcutHandlerRef.current('go-forward');
      } else if ((e.metaKey || e.ctrlKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        shortcutHandlerRef.current('zoom-in');
      } else if ((e.metaKey || e.ctrlKey) && e.key === '-') {
        e.preventDefault();
        shortcutHandlerRef.current('zoom-out');
      } else if ((e.metaKey || e.ctrlKey) && e.key === '0') {
        e.preventDefault();
        shortcutHandlerRef.current('zoom-reset');
      } else if (e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        shortcutHandlerRef.current('switch-space');
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      unsubTabs();
      unsubEvents();
      unsubApproval();
      unsubControlPlane();
      unsubAgentSession();
      unsubFindResult();
      unsubShortcut();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const activeWebTab = useMemo(
    () => (surface?.kind === 'web' ? tabs.find((t) => t.id === surface.tabId) ?? null : null),
    [surface, tabs],
  );

  useEffect(() => {
    if (!refOverlay) return;
    const tab = tabs.find((entry) => entry.id === refOverlay.tabId);
    if (!tab || tab.isLoading || tab.documentVersion !== refOverlay.documentVersion) {
      setRefOverlay(null);
      if (tab) void window.intra.tabs.setRefOverlay(tab.id, false);
    }
  }, [tabs, refOverlay]);

  useEffect(() => {
    if (!findOpen || !activeWebTab || activeWebTab.isNewTab || activeWebTab.isLoading) return;
    setFindMatch({ active: 0, total: 0 });
    void window.intra.tabs.findInPage(activeWebTab.id, findQuery, { forward: true, findNext: true });
  }, [findOpen, findQuery, activeWebTab?.id, activeWebTab?.documentVersion, activeWebTab?.isLoading]);

  // Keep the local example on its own blank tab. Never hide live work or an approval.
  const reviewing = accessControl.waitingRequests.find(r => r.requestId === reviewId);
  useEffect(() => {
    if (!reviewing || sidebarMode !== 'lab' || !chatOpen || approvalModalOpen || accessControl.frozen) {
      setReviewId(null);
    }
  }, [reviewing, sidebarMode, chatOpen, approvalModalOpen, accessControl.frozen]);

  const realWebTabs = useMemo(() => tabs.filter((t) => !t.isNewTab), [tabs]);
  const selectedTabs = useMemo(() => realWebTabs.filter((t) => t.selectedForTask), [realWebTabs]);

  const syncWebViewBounds = useCallback(() => {
    const el = viewportRef.current;
    const isRealWebVisible =
      surface?.kind === 'web' &&
      Boolean(activeWebTab && !activeWebTab.isNewTab) &&
      !settingsOpen &&
      Boolean(el);

    const next =
      !el || !isRealWebVisible
        ? { x: 0, y: 0, width: 0, height: 0, visible: false }
        : (() => {
            const rect = el.getBoundingClientRect();
            return {
              x: Math.round(rect.left),
              y: Math.round(rect.top),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              visible: rect.width > 10 && rect.height > 10,
            };
          })();

    const prev = lastSentBoundsRef.current;
    if (
      prev &&
      prev.x === next.x &&
      prev.y === next.y &&
      prev.width === next.width &&
      prev.height === next.height &&
      prev.visible === next.visible
    ) {
      return;
    }

    lastSentBoundsRef.current = next;
    void window.intra.tabs.setViewportBounds(next);
  }, [activeWebTab, settingsOpen, surface]);

  useEffect(() => {
    if (
      approvalModalOpen &&
      accessControl.pendingPairings.length === 0 &&
      accessControl.waitingRequests.length === 0
    ) {
      setApprovalModalOpen(false);
    }
  }, [
    approvalModalOpen,
    accessControl.pendingPairings.length,
    accessControl.waitingRequests.length,
  ]);

  useEffect(() => {
    const start = performance.now();
    let rafId = 0;
    const tick = (now: number) => {
      syncWebViewBounds();
      if (now - start < 320) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [leftSidebarCollapsed, chatOpen, syncWebViewBounds]);

  const handleCheckUpdate = useCallback(
    async (showToast: boolean) => {
      setCheckingUpdate(true);
      try {
        const res = await window.intra.updates.check();
        setUpdateInfo(res);
        if (res.status === 'update-available' && res.latestVersion) {
          setUpdateBannerDismissed(false);
          if (showToast) {
            toast.success(t('update.available', { version: res.latestVersion }));
          }
        } else if (res.status === 'up-to-date' && showToast) {
          toast.success(t('update.upToDate'));
        } else if (res.status === 'error' && showToast) {
          toast.error(t('update.checkFailed'));
        }
      } finally {
        setCheckingUpdate(false);
      }
    },
    [t],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void handleCheckUpdate(false);
    }, 3_000);
    return () => window.clearTimeout(timer);
  }, [handleCheckUpdate]);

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
  }, [
    syncWebViewBounds,
    chatOpen,
    leftSidebarCollapsed,
    activePartition,
    findOpen,
    accessControl.frozen,
    accessControl.waitingRequests.length,
    accessControl.lockedRequests.length,
    agentSession.status,
    updateInfo?.status,
    updateBannerDismissed,
  ]);

  const currentTaskEntry = useMemo(
    () => (activeTaskId ? (taskEntries.find((e) => e.task.id === activeTaskId) ?? null) : null),
    [activeTaskId, taskEntries],
  );

  const currentRun: Run | null = useMemo(
    () =>
      currentTaskEntry?.runs.find((r) => r.id === activeRunId) ??
      currentTaskEntry?.runs.at(-1) ??
      null,
    [activeRunId, currentTaskEntry],
  );

  const currentRunIndex = useMemo(() => {
    if (!currentTaskEntry || !currentRun) return 0;
    const idx = currentTaskEntry.runs.findIndex((r) => r.id === currentRun.id);
    return idx >= 0 ? idx : currentTaskEntry.runs.length - 1;
  }, [currentRun, currentTaskEntry]);

  const isRunning =
    currentRun?.status === 'running' ||
    currentRun?.status === 'planning' ||
    currentRun?.status === 'verifying';

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeTaskId, activeRunId, activeArtifact, externalApproval]);

  useEffect(() => {
    if (!currentRun) {
      setElapsedSeconds(0);
      return;
    }
    const startMs = Date.parse(currentRun.createdAt) || Date.now();
    const endMs = currentRun.finishedAt ? Date.parse(currentRun.finishedAt) : null;
    const compute = () =>
      Math.max(0, Math.floor(((endMs ?? Date.now()) - startMs) / 1000));

    setElapsedSeconds(compute());
    if (!isRunning) return;

    const timer = window.setInterval(() => {
      setElapsedSeconds(compute());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [currentRun, isRunning]);

  const researchProgressModel = useMemo(() => {
    const taskSources = currentTaskEntry?.task.sources ?? [];
    const dims = currentRun?.constraints.dimensions ?? [
      t('compare.dimCore'),
      t('compare.dimHighlights'),
      t('compare.dimLimits'),
    ];
    const sectionTitles =
      currentTaskEntry?.task.template === 'web_research.v1'
        ? dims
        : [t('compare.stepCapture'), t('compare.stepExtract'), t('compare.stepVerify')];

    const sectionIds = sectionTitles.map((_, i) => `sec_${i}`);
    const sourceStatusMap = new Map<string, 'queued' | 'reading' | 'read' | 'skipped'>();
    for (const s of taskSources) sourceStatusMap.set(s.sourceId, 'queued');

    let summarizeStarted = false;
    for (const ev of runEvents) {
      const p = ev.payload ?? {};
      const sid = p.sourceId ? String(p.sourceId) : undefined;
      const kind = String(p.kind ?? '');
      if (sid && sourceStatusMap.has(sid)) {
        if (ev.type === 'step.started') sourceStatusMap.set(sid, 'reading');
        else if (ev.type === 'step.succeeded' && kind === 'extract') sourceStatusMap.set(sid, 'read');
        else if (ev.type === 'step.failed') sourceStatusMap.set(sid, 'skipped');
      }
      if (
        (kind === 'summarize' || kind === 'calculate' || kind === 'verify') &&
        ev.type === 'step.started'
      ) {
        summarizeStarted = true;
      }
    }

    let hasReading = false;
    const mappedSources: ResearchSource[] = taskSources.map((src) => {
      let st = sourceStatusMap.get(src.sourceId) ?? 'queued';
      if (st === 'reading') {
        if (!hasReading && isRunning) hasReading = true;
        else st = 'queued';
      }
      return {
        id: src.sourceId,
        title: src.title || parseSiteDomain(src.url, src.sourceId),
        domain: parseSiteDomain(src.url, src.sourceId),
        status: st,
        sections: sectionIds,
      };
    });

    const readSourceIds = mappedSources.filter((s) => s.status === 'read').map((s) => s.id);
    const ratio = mappedSources.length > 0 ? readSourceIds.length / mappedSources.length : 0;
    const activeSectionIdx = summarizeStarted
      ? sectionTitles.length - 1
      : Math.min(sectionTitles.length - 1, Math.floor(ratio * sectionTitles.length));

    const mappedSections: ResearchSection[] = sectionTitles.map((title, idx) => {
      let st: ResearchSection['status'] = 'queued';
      if (currentRun?.status === 'succeeded' || currentRun?.status === 'partial') st = 'done';
      else if (idx < activeSectionIdx) st = 'done';
      else if (idx === activeSectionIdx && isRunning) st = 'writing';
      return {
        id: `sec_${idx}`,
        title,
        status: st,
        cites: st !== 'queued' ? readSourceIds : undefined,
      };
    });

    return { sources: mappedSources, sections: mappedSections };
  }, [currentRun, currentTaskEntry, isRunning, runEvents, t]);

  const localizePreset = useCallback(
    (p: ModelPreset): { name: string; description: string } => {
      switch (p.id) {
        case 'fixture':
          return { name: t('models.fixture.name'), description: t('models.fixture.desc') };
        case 'openai':
          return { name: p.name, description: t('models.openai.desc') };
        case 'gemini':
          return { name: p.name, description: t('models.gemini.desc') };
        case 'deepseek':
          return { name: p.name, description: t('models.deepseek.desc') };
        case 'ollama':
          return { name: t('models.ollama.name'), description: t('models.ollama.desc') };
        case 'custom':
          return { name: t('models.custom.name'), description: t('models.custom.desc') };
        default:
          return { name: p.name, description: p.description };
      }
    },
    [t],
  );

  const orderedChatModels: ChatModel[] = useMemo(() => {
    const mapped: ChatModel[] = MODEL_PRESETS.map((p) => {
      const loc = localizePreset(p);
      return {
        id: p.id,
        name:
          p.id === 'custom' && settings?.mode === 'byok' && detectPresetId(settings) === 'custom'
            ? settings.modelId
            : loc.name,
        description: loc.description,
      };
    });
    const activeIdx = mapped.findIndex((m) => m.id === selectedPresetId);
    if (activeIdx <= 0) return mapped;
    const chosen = mapped[activeIdx]!;
    return [chosen, ...mapped.slice(0, activeIdx), ...mapped.slice(activeIdx + 1)];
  }, [selectedPresetId, settings, localizePreset]);

  const closeFindBar = useCallback(() => {
    setFindOpen(false);
    setFindMatch({ active: 0, total: 0 });
    if (activeWebTab && !activeWebTab.isNewTab) {
      void window.intra.tabs.stopFindInPage(activeWebTab.id);
    }
  }, [activeWebTab]);

  const switchToWebTab = async (tabId: string) => {
    if (findOpen && activeWebTab?.id !== tabId) {
      closeFindBar();
    }
    setSurface({ kind: 'web', tabId });
    await window.intra.tabs.activate(tabId);
    const t = tabs.find((x) => x.id === tabId);
    if (t) setAddressInput(t.isNewTab ? '' : t.url);
  };

  const switchToTaskTab = async (taskId: string, runId?: string) => {
    if (findOpen) {
      closeFindBar();
    }
    await window.intra.tabs.activate(null);
    setSurface({ kind: 'task', taskId });
    setChatOpen(true);
    await refreshTasks(taskId, runId);
  };

  const handleNavigateUrl = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    addressInputRef.current?.blur();
    if (surface?.kind === 'web' && activeWebTab) {
      await window.intra.tabs.navigate(activeWebTab.id, trimmed);
    } else {
      const created = await window.intra.tabs.create(trimmed);
      setSurface({ kind: 'web', tabId: created.id });
    }
  };

  // Start Page bar matches ego-lite / Chromium Google Search: always navigate URL or search Google
  const handleStartUnifiedSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = startInput.trim();
    if (!trimmed) return;

    setStartSuggestOpen(false);
    setStartSuggestIndex(-1);
    setStartInput('');
    await handleNavigateUrl(trimmed);
  };

  const handleQuickModelSelect = async (presetId: string) => {
    const preset = MODEL_PRESETS.find((p) => p.id === presetId);
    if (!preset || !settings) return;
    if (preset.requiresKey) {
      if (preset.id !== 'custom' && selectedPresetId === presetId && settings.hasApiKey) return;
      setSettingsPanel({ tab: 'model', preset: selectedPresetId === presetId ? undefined : preset });
      return;
    }

    const source = preset.mode === 'fixture' ? settings : preset;
    try {
      const updated = await window.intra.settings.update({
        mode: preset.mode, baseUrl: source.baseUrl, modelId: source.modelId,
      });
      setSettings(updated);
      toast.success(preset.mode === 'fixture'
        ? t('toast.switchedFixture')
        : t('toast.switchedPreset', { name: localizePreset(preset).name }));
    } catch {
      toast.error(t('settings.saveFailed'));
    }
  };

  const handleInspectEvidence = async (evidenceIds: string[], contextNote?: string) => {
    const firstId = evidenceIds[0];
    if (!firstId) return;
    try {
      const ev = evidenceMap[firstId] ?? (await window.intra.evidence.get(firstId));
      setInspectedEvidence({ evidence: ev, contextNote });
    } catch {
      toast.error(t('toast.evidenceFailed'));
    }
  };

  const jumpToSourceQuote = async (sourceId: string, exactText?: string) => {
    const tabExists = tabs.some((t) => t.id === sourceId);
    if (!tabExists) {
      toast.info(t('toast.tabClosedSnapshot'));
      return;
    }
    setSurface({ kind: 'web', tabId: sourceId });
    const found = await window.intra.tabs.focusQuote(sourceId, exactText);
    toast.success(found ? t('toast.quoteHighlighted') : t('toast.switchedToPage'));
  };

  const externalPreviewItems = useMemo(() => {
    if (!externalApproval) return [];
    return externalApproval.request.sourceIds.map((sid) => {
      const matchedTab = tabs.find((t) => t.id === sid);
      return {
        id: sid,
        label: matchedTab?.title || t('compare.tabFallback', { id: sid }),
        meta: matchedTab
          ? parseSiteDomain(matchedTab.sanitizedUrl || matchedTab.url, t('compare.readonlySnapshot'))
          : t('compare.readonlySnapshot'),
      };
    });
  }, [externalApproval, tabs, t]);

  const getTabSpaceKey = (tab: BrowserTabInfo): 'browsing' | 'prod' | 'staging' => {
    if (tab.partition === 'persist:intra-prod') return 'prod';
    if (tab.partition === 'persist:intra-staging') return 'staging';
    return 'browsing';
  };

  const SPACES: Array<{
    key: 'browsing' | 'prod' | 'staging';
    label: string;
    shortLabel: string;
    dotColor: string;
  }> = [
    {
      key: 'browsing',
      label: t('spaces.browsing.label'),
      shortLabel: t('spaces.browsing.short'),
      dotColor: '#71717a',
    },
    {
      key: 'prod',
      label: t('spaces.prod.label'),
      shortLabel: t('spaces.prod.short'),
      dotColor: '#f97316',
    },
    {
      key: 'staging',
      label: t('spaces.staging.label'),
      shortLabel: t('spaces.staging.short'),
      dotColor: '#0ea5e9',
    },
  ];

  const activeSpaceMeta = SPACES.find((s) => s.key === activePartition) ?? SPACES[0]!;
  const visibleTabs = tabs.filter((t) => getTabSpaceKey(t) === activePartition);
  const aiTargetTabId =
    accessControl.activePreview?.tabId ??
    accessControl.waitingRequests[0]?.selectedTabId ??
    accessControl.lockedRequests[0]?.selectedTabId ??
    null;
  const aiTargetTab = aiTargetTabId ? tabs.find((t) => t.id === aiTargetTabId) ?? null : null;
  const activeAiSpaceKey = aiTargetTab ? getTabSpaceKey(aiTargetTab) : null;

  const switchSpace = async (spaceKey: 'browsing' | 'prod' | 'staging') => {
    setActivePartition(spaceKey);
    const spaceTabs = tabs.filter((t) => getTabSpaceKey(t) === spaceKey);
    if (spaceTabs.length > 0) {
      await switchToWebTab(spaceTabs[spaceTabs.length - 1]!.id);
    } else {
      const created = await window.intra.tabs.create(undefined, spaceKey);
      setSurface({ kind: 'web', tabId: created.id });
    }
  };
  switchSpaceRef.current = switchSpace;

  const handleNewTab = async () => {
    if (findOpen) closeFindBar();
    const created = await window.intra.tabs.create(undefined, activePartitionRef.current);
    setSurface({ kind: 'web', tabId: created.id });
    setAddressInput('');
  };

  const handleReopenClosedTab = async () => {
    const reopened = await window.intra.tabs.reopenClosed();
    if (!reopened) {
      toast(t('toast.noClosedTabs'));
      return;
    }
    const nextSpace = getTabSpaceKey(reopened);
    setActivePartition(nextSpace);
    setSurface({ kind: 'web', tabId: reopened.id });
    setAddressInput(reopened.isNewTab ? '' : reopened.url);
    toast.success(t('toast.reopenedTab', { title: reopened.title || reopened.sanitizedUrl }));
  };

  shortcutHandlerRef.current = (action) => {
    switch (action) {
      case 'new-tab':
        void handleNewTab();
        break;
      case 'close-tab':
        if (surface?.kind === 'web' && activeWebTab) {
          void window.intra.tabs.close(activeWebTab.id);
        }
        break;
      case 'reopen-tab':
        void handleReopenClosedTab();
        break;
      case 'focus-address':
        addressInputRef.current?.focus();
        addressInputRef.current?.select();
        break;
      case 'toggle-find':
        if (surface?.kind === 'web' && activeWebTab && !activeWebTab.isNewTab) {
          setFindOpen(true);
          window.setTimeout(() => {
            findInputRef.current?.focus();
            findInputRef.current?.select();
          }, 0);
        }
        break;
      case 'reload-tab':
        if (activeWebTab && !activeWebTab.isNewTab) {
          void window.intra.tabs.reload(activeWebTab.id);
        }
        break;
      case 'go-back':
        if (activeWebTab?.canGoBack) {
          void window.intra.tabs.goBack(activeWebTab.id);
        }
        break;
      case 'go-forward':
        if (activeWebTab?.canGoForward) {
          void window.intra.tabs.goForward(activeWebTab.id);
        }
        break;
      case 'zoom-in':
        if (activeWebTab && !activeWebTab.isNewTab) {
          void window.intra.tabs.adjustZoom(activeWebTab.id, 'in');
        }
        break;
      case 'zoom-out':
        if (activeWebTab && !activeWebTab.isNewTab) {
          void window.intra.tabs.adjustZoom(activeWebTab.id, 'out');
        }
        break;
      case 'zoom-reset':
        if (activeWebTab && !activeWebTab.isNewTab) {
          void window.intra.tabs.adjustZoom(activeWebTab.id, 'reset');
        }
        break;
      case 'toggle-chat':
        setChatOpen((v) => !v);
        break;
      case 'switch-space': {
        const order: Array<'browsing' | 'prod' | 'staging'> = ['browsing', 'prod', 'staging'];
        const current = activePartitionRef.current;
        const nextKey = order[(order.indexOf(current) + 1) % order.length]!;
        void switchSpaceRef.current(nextKey);
        break;
      }
    }
  };

  const handleLocateActivity = async (evidenceId: string) => {
    try {
      const { located, stale } = await window.intra.accessControl.locateEvidence(evidenceId);
      if (located && !stale) {
        toast.success(t('toast.quoteHighlighted'));
        return;
      }
    } catch {
      // The source may have expired or been cleared. Do not display IPC errors.
    }
    toast.error(t('activity.expired'));
  };

  const handleDemo = async () => {
    setSidebarMode('plan');
    const tab = activeWebTab?.isNewTab
      ? activeWebTab
      : await window.intra.tabs.create(undefined, activePartitionRef.current);
    setSurface({ kind: 'web', tabId: tab.id });
    await window.intra.agentSession.runMultiAgentDemo(tab.id);
  };

  const handleResumeOrConfirm = () => {
    if (agentSession.demoResultPending) {
      void window.intra.agentSession.confirmDemoResult(agentSession.sessionId);
    } else {
      void window.intra.agentSession.resume();
    }
  };

  const handleToggleKillSwitch = async () => {
    const nextFrozen = !accessControl.frozen;
    const res = await window.intra.accessControl.setFrozen(nextFrozen);
    if (nextFrozen) {
      toast(t('toast.frozen', { count: res.wipedRequests }));
    } else {
      toast.success(t('toast.resumed'));
    }
  };

  const handleSendAgentChat = async (
    rawGoal: string,
    options?: {
      readOnly?: boolean;
      targetTabId?: string;
      systemPromptAddon?: string;
      temperature?: number;
    },
  ) => {
    const goal = rawGoal.trim();
    if (!goal || agentSession.status === 'running') return;
    setSidebarMode('lab');
    setChatOpen(true);
    const activePreset = orderedChatModels.find((m) => m.id === selectedPresetId);
    const actorLabel =
      settings?.mode === 'byok'
        ? (activePreset?.name ?? settings.modelId)
        : 'Intra AI';
    const targetTabId =
      options?.targetTabId ?? (activeWebTab?.isNewTab ? undefined : activeWebTab?.id);
    await window.intra.agentSession.sendChat(
      goal,
      targetTabId,
      {
        readOnly: options?.readOnly,
        actorLabel,
        systemPromptAddon: options?.systemPromptAddon,
        temperature: options?.temperature,
      },
    );
  };

  const hasPendingApproval = Boolean(externalApproval && externalApproval.decision === null);
  const offeredTasks = accessControl.pairedClients.filter((c) => c.task?.handoff?.stage === 'offered').length;
  const pausedTasks = accessControl.pairedClients.filter((c) => c.task?.status === 'paused_human').length;
  const startIntent = classifyStartInput(startInput, realWebTabs.length);
  const currentWaitingReq = accessControl.waitingRequests[0] ?? null;
  const currentLockedReq = accessControl.lockedRequests[0] ?? null;
  const latestStep = agentSession.steps.at(-1);
  const runningStep = agentSession.steps.findLast((step) => step.status === 'running');
  const activeAgentActorName = currentWaitingReq?.clientLabel ?? runningStep?.actor ?? agentSession.actor;
  // Quick reads and scrolls can finish between two paints. Keep their real outcome
  // legible briefly without delaying the engine or leaving takeover controls enabled.
  const [recentPageStepId, setRecentPageStepId] = useState<string>();
  useEffect(() => {
    if (!latestStep || !isPageStep(latestStep) || latestStep.status !== 'done') return;
    const id = latestStep.id;
    setRecentPageStepId(id);
    const timer = window.setTimeout(() => setRecentPageStepId(undefined), 1800);
    return () => window.clearTimeout(timer);
  }, [latestStep?.id, latestStep?.status]);
  const showPageResult = agentSession.status === 'completed' && latestStep &&
    latestStep.id === recentPageStepId && latestStep.tabId === activeWebTab?.id;
  const activeAgentBrand = resolveAgentBrand(activeAgentActorName);
  const [focusedAgentName, setFocusedAgentName] = useState<string | null>(null);

  useEffect(() => {
    if (agentSession.status === 'idle' || agentSession.status === 'stopped') {
      setFocusedAgentName(null);
    }
  }, [agentSession.status, agentSession.sessionId]);

  const liveBarAgents = useMemo(() => {
    const map = new Map<string, 'working' | 'waiting' | 'done'>();
    for (const step of agentSession.steps) {
      const name = (step.actor ?? agentSession.actor).trim();
      if (!name || name === 'You') continue;
      if (step.status === 'running' || step.status === 'pending') {
        map.set(name, 'working');
      } else if (step.status === 'paused_human') {
        map.set(name, 'waiting');
      } else if (!map.has(name)) {
        map.set(name, 'done');
      }
    }
    const activeName = agentSession.actor?.trim();
    if (activeName && !map.has(activeName)) {
      map.set(
        activeName,
        agentSession.status === 'paused_human' || agentSession.takeoverActive
          ? 'waiting'
          : agentSession.status === 'running'
            ? 'working'
            : 'done',
      );
    } else if (activeName && agentSession.status === 'running' && map.get(activeName) === 'done') {
      map.set(activeName, 'working');
    }
    return [...map.entries()].map(([name, status]) => ({
      name,
      status,
      brand: resolveAgentBrand(name),
    }));
  }, [agentSession.steps, agentSession.actor, agentSession.status, agentSession.takeoverActive]);

  const handleToggleAgentFocus = (agentName: string) => {
    const next = focusedAgentName === agentName ? null : agentName;
    setFocusedAgentName(next);
    const targetTabId =
      activeWebTab && !activeWebTab.isNewTab ? activeWebTab.id : agentSession.activeTabId;
    if (targetTabId) {
      void window.intra.tabs.focusAgentCursor(targetTabId, next);
    }
  };

  const renderLiveAvatarCluster = () => {
    if (liveBarAgents.length === 0) return null;
    return (
      <div className="agent-live-avatars" role="group" aria-label={t('taskCard.agentsAria')}>
        {liveBarAgents.map(({ name, status, brand }) => {
          const isFocused = focusedAgentName === name;
          const isDimmed = Boolean(focusedAgentName && !isFocused);
          return (
            <button
              key={name}
              type="button"
              className={[
                'agent-live-avatar-btn',
                isFocused ? 'is-focused' : '',
                isDimmed ? 'is-dimmed' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={{ '--intra-av-color': brand.color } as React.CSSProperties}
              aria-pressed={isFocused}
              aria-label={name}
              title={
                isFocused
                  ? t('liveBar.clearAgentFocusTitle')
                  : t('liveBar.focusAgentTitle', { agent: name })
              }
              onClick={() => handleToggleAgentFocus(name)}
            >
              {brand.logo}
              <span
                className={`agent-live-avatar-badge is-${status}`}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
    );
  };
  const pageInUse = activeWebTab && !activeWebTab.isNewTab && (
    runningStep?.tabId === activeWebTab.id ||
    (agentSession.status === 'running' && latestStep?.tabId === activeWebTab.id) ||
    (currentWaitingReq && (!aiTargetTabId || aiTargetTabId === activeWebTab.id))
  );
  const viewportFrameState: 'frozen' | 'paused' | 'live' | 'loading' | 'idle' =
    accessControl.frozen
      ? 'frozen'
      : agentSession.status === 'paused_human' || agentSession.takeoverActive
        ? 'paused'
        : pageInUse
          ? 'live'
          : activeWebTab?.isLoading
            ? 'loading'
            : 'idle';

  return (
    <div className="app-shell" data-action={sidebarMode === 'plan' && chatOpen}>
      {/* Full-Height 3-Column Layout: Left Tabs Column | Center Browser Column | Right AI Column */}
      <div className="workspace-body">
        {/* Column 1: Left Tabs & Spaces */}
        <LeftTabsRail
          preview={false}
          collapsed={leftSidebarCollapsed}
          onCollapse={() => setLeftSidebarCollapsed(true)}
          activeWebTab={activeWebTab}
          visibleTabs={visibleTabs}
          surface={surface}
          aiTargetTabId={aiTargetTabId}
          viewportFrameState={viewportFrameState}
          activeAgentColor={activeAgentBrand.color}
          onNewTab={() => void handleNewTab()}
          onReopenClosedTab={() => void handleReopenClosedTab()}
          onOpenSettings={() => {
            setSettingsPanel({ tab: 'general' });
          }}
          onSwitchToWebTab={(tabId) => void switchToWebTab(tabId)}
        />

        {/* Column 2: Center Browser Stage with its own 44px header */}
        <main className="center-stage">
          <div
            className={`col-header center-col-header ${leftSidebarCollapsed ? 'with-traffic-lights' : ''}`}
          >
            <div
              className={`center-left-controls ${leftSidebarCollapsed ? 'visible' : ''}`}
              aria-hidden={!leftSidebarCollapsed}
              inert={!leftSidebarCollapsed || undefined}
            >
              <button
                type="button"
                className="icon-btn"
                title={t('toolbar.toggleLeftSidebarExpand')}
                aria-label={t('toolbar.toggleLeftSidebarExpand')}
                onClick={() => setLeftSidebarCollapsed(false)}
              >
                <PanelLeft size={15} />
              </button>
              <div className="nav-group">
                <button
                  type="button"
                  className="icon-btn"
                  disabled={!activeWebTab?.canGoBack}
                  onClick={() => activeWebTab && void window.intra.tabs.goBack(activeWebTab.id)}
                  title={t('toolbar.back')}
                >
                  <ArrowLeft size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={!activeWebTab?.canGoForward}
                  onClick={() => activeWebTab && void window.intra.tabs.goForward(activeWebTab.id)}
                  title={t('toolbar.forward')}
                >
                  <ArrowRight size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={!activeWebTab || activeWebTab.isNewTab}
                  onClick={() => activeWebTab && void window.intra.tabs.reload(activeWebTab.id)}
                  title={t('toolbar.reload')}
                >
                  <RotateCw size={14} className={activeWebTab?.isLoading ? 'spin' : ''} />
                </button>
              </div>
            </div>

            <form
              className="omnibox"
              onSubmit={(e) => {
                e.preventDefault();
                void handleNavigateUrl(addressInput);
              }}
            >
              {activePartition !== 'browsing' && (
                <span
                  className={`ego-space-badge ${activePartition}`}
                  title="当前账号工作区，不同工作区的登录状态互不影响 (⌥S 切换)"
                >
                  <span
                    className="ego-space-dot"
                    style={{ background: activeSpaceMeta.dotColor }}
                  />
                  <span>{activeSpaceMeta.shortLabel}</span>
                </span>
              )}

              {surface?.kind === 'task' ? (
                <FileText size={13.5} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
              ) : activeWebTab?.isNewTab ? (
                <ActionIcon name="Google" />
              ) : activeWebTab?.url.startsWith('https://') ? (
                <Lock size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
              ) : (
                <Globe size={13.5} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
              )}

              <input
                ref={addressInputRef}
                className="omnibox-input"
                value={
                  surface?.kind === 'task'
                    ? t('toolbar.addressTaskPrefix', { goal: currentTaskEntry?.task.goal ?? '' })
                    : addressInput
                }
                readOnly={surface?.kind === 'task'}
                onChange={(e) => setAddressInput(e.target.value)}
                onFocus={(e) => {
                  if (surface?.kind === 'task') return;
                  omniboxJustFocusedRef.current = true;
                  e.currentTarget.select();
                }}
                onMouseUp={(e) => {
                  if (omniboxJustFocusedRef.current) {
                    omniboxJustFocusedRef.current = false;
                    e.preventDefault();
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setAddressInput(activeWebTab && !activeWebTab.isNewTab ? activeWebTab.url : '');
                    omniboxJustFocusedRef.current = false;
                    e.currentTarget.blur();
                  }
                }}
                placeholder={t('toolbar.addressPlaceholder')}
              />
              {activeWebTab?.isNewTab && !addressInput && <kbd className="act-shortcut">⌘ L</kbd>}

              {surface?.kind === 'web' &&
                activeWebTab &&
                !activeWebTab.isNewTab &&
                activeWebTab.zoomPercent !== undefined &&
                activeWebTab.zoomPercent !== 100 && (
                  <button
                    type="button"
                    className="zoom-reset-chip"
                    title={t('toolbar.resetZoomTitle')}
                    onClick={() => void window.intra.tabs.adjustZoom(activeWebTab.id, 'reset')}
                  >
                    {activeWebTab.zoomPercent}%
                  </button>
                )}

              {surface?.kind === 'web' && activeWebTab && !activeWebTab.isNewTab && (
                <button
                  type="button"
                  className={`context-chip ${activeWebTab.selectedForTask ? 'selected' : ''}`}
                  onClick={() => void window.intra.tabs.toggleSelected(activeWebTab.id)}
                >
                  {activeWebTab.selectedForTask ? <Check size={11} /> : <Plus size={11} />}
                  <span>
                    {activeWebTab.selectedForTask ? t('toolbar.addedToChat') : t('toolbar.addToChat')}
                  </span>
                </button>
              )}
            </form>

            <div
              className={`center-right-toggle ${!chatOpen ? 'visible' : ''}`}
              aria-hidden={chatOpen}
              inert={chatOpen || undefined}
            >
              <button
                type="button"
                className="icon-btn"
                style={{ position: 'relative' }}
                onClick={() => {
                  if (pausedTasks || offeredTasks) setSidebarMode('plan');
                  setChatOpen(true);
                }}
                title={t('toolbar.aiActivityTitle')}
                aria-label={t('toolbar.aiActivity')}
              >
                <PanelRight size={15} />
                {(accessControl.frozen ||
                  offeredTasks > 0 || pausedTasks > 0 ||
                  accessControl.waitingRequests.length > 0 ||
                  hasPendingApproval) && (
                  <span
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: 5,
                      right: 5,
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: '#d97706',
                    }}
                  />
                )}
              </button>
            </div>

            {activeWebTab?.isLoading && <div className="loading-line" />}
          </div>

          {findOpen && surface?.kind === 'web' && activeWebTab && !activeWebTab.isNewTab && (
            <div className="find-bar">
              <Search size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
              <input
                ref={findInputRef}
                autoFocus
                className="find-bar-input"
                value={findQuery}
                placeholder={t('find.placeholder')}
                onChange={(e) => setFindQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    closeFindBar();
                  } else if (e.key === 'Enter' && findQuery) {
                    e.preventDefault();
                    void window.intra.tabs.findInPage(activeWebTab.id, findQuery, {
                      forward: !e.shiftKey,
                      findNext: false,
                    });
                  }
                }}
              />
              <span className="find-bar-count">
                {findQuery
                  ? findMatch.total > 0
                    ? `${findMatch.active} / ${findMatch.total}`
                    : t('find.noMatches')
                  : ''}
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 24, height: 24 }}
                disabled={!findQuery}
                title={t('find.prev')}
                aria-label={t('find.prev')}
                onClick={() =>
                  void window.intra.tabs.findInPage(activeWebTab.id, findQuery, {
                    forward: false,
                    findNext: false,
                  })
                }
              >
                <ChevronUp size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 24, height: 24 }}
                disabled={!findQuery}
                title={t('find.next')}
                aria-label={t('find.next')}
                onClick={() =>
                  void window.intra.tabs.findInPage(activeWebTab.id, findQuery, {
                    forward: true,
                    findNext: false,
                  })
                }
              >
                <ChevronDown size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 24, height: 24 }}
                title={t('find.close')}
                aria-label={t('find.close')}
                onClick={closeFindBar}
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* ego-lite-inspired Task-Space Live Control Bar */}
          {accessControl.frozen ? (
            <div className="agent-live-bar live-frozen">
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
                <ShieldOff size={14} />
                <span>{t('liveBar.frozenText')}</span>
              </div>
              <div className="agent-live-actions">
                <Button size="sm" variant="secondary" onClick={() => void handleToggleKillSwitch()}>
                  {t('common.resume')}
                </Button>
              </div>
            </div>
          ) : currentWaitingReq ? (
            <div className="agent-live-bar live-scanning">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  minWidth: 0,
                  overflow: 'hidden',
                }}
              >
                <span className="activity-live-dot" aria-hidden="true" />
                <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                  {currentWaitingReq.clientLabel}
                </span>
                <span
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {t('liveBar.viewingPage', {
                    page: aiTargetTab ? `"${aiTargetTab.title}"` : t('liveBar.currentPageFallback'),
                  })}
                </span>
              </div>
              <div className="agent-live-actions">
                {activeAiSpaceKey && activeAiSpaceKey !== activePartition && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void switchSpace(activeAiSpaceKey)}
                  >
                    {t('liveBar.switchToPage')}
                  </Button>
                )}
                {(currentWaitingReq.loginPaused ||
                  currentWaitingReq.handoffReason === 'need_login') &&
                  activeWebTab &&
                  !activeWebTab.isNewTab && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={async () => {
                        await window.intra.accessControl.preparePreview(
                          currentWaitingReq.requestId,
                          activeWebTab.id,
                        );
                        setChatOpen(true);
                        setApprovalModalOpen(true);
                      }}
                    >
                      {t('approval.loginDoneRefresh')}
                    </Button>
                  )}
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    setChatOpen(true);
                    setApprovalModalOpen(true);
                  }}
                >
                  {locale === 'en' ? 'Review' : '审查预览'}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  title={t('perm.humanTakeover')}
                  onClick={async () => {
                    await window.intra.accessControl.pauseForLogin(currentWaitingReq.requestId);
                    toast(t('toast.pausedForManualOp'));
                  }}
                >
                  <KeyRound size={11.5} />
                  <span>{t('liveBar.iWillOperate')}</span>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    await window.intra.accessControl.rejectOrStop(
                      currentWaitingReq.requestId,
                      'cancelled',
                    );
                    toast(t('toast.stoppedNoData'));
                  }}
                >
                  <Square size={10.5} />
                  <span>{t('common.stop')}</span>
                </Button>
              </div>
            </div>
          ) : currentLockedReq ? (
            <div className="agent-live-bar live-locked">
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
                <Check size={13.5} />
                <span>
                  {t('liveBar.approvedWaitingRead', { client: currentLockedReq.clientLabel })}
                </span>
              </div>
              <div className="agent-live-actions">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    await window.intra.accessControl.rejectOrStop(
                      currentLockedReq.requestId,
                      'cancelled',
                    );
                    toast(t('toast.revokedSend'));
                  }}
                >
                  <Square size={10.5} />
                  <span>{t('common.stop')}</span>
                </Button>
              </div>
            </div>
          ) : agentSession.status === 'paused_human' || agentSession.takeoverActive ? (
            <div className="agent-live-bar live-frozen">
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
                <Hand size={13.5} />
                <span>
                  {agentSession.pauseReason ?? t('liveBar.defaultPauseReason')}
                </span>
              </div>
              <div className="agent-live-actions">
                {renderLiveAvatarCluster()}
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Play size={11} />}
                  onClick={handleResumeOrConfirm}
                >
                  {t(agentSession.demoResultPending ? 'plan.confirmDemo' : 'liveBar.handBackContinue')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Square size={10.5} />}
                  onClick={() => void window.intra.agentSession.stop()}
                >
                  {t('common.stop')}
                </Button>
              </div>
            </div>
          ) : agentSession.status === 'running' && !runningStep?.principalId ? (
            <div className="agent-live-bar live-scanning">
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                <span
                  className="activity-live-dot"
                  aria-hidden="true"
                  style={{
                    background: activeAgentBrand.color,
                    boxShadow: `0 0 0 3px color-mix(in srgb, ${activeAgentBrand.color} 28%, transparent)`,
                  }}
                />
                <span
                  className="agent-live-brand-icon"
                  aria-hidden="true"
                  style={{ color: activeAgentBrand.color }}
                >
                  {activeAgentBrand.logo}
                </span>
                <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                  {activeAgentActorName}
                </span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {runningStep?.title ?? (pageInUse && latestStep?.status === 'done'
                    ? t(`activity.action.${latestStep.action}`) + ' · ' + t('activity.status.done')
                    : t('liveBar.defaultRunningAction'))}
                </span>
              </div>
              <div className="agent-live-actions">
                {renderLiveAvatarCluster()}
                <Button
                  size="sm"
                  variant="secondary"
                  title={t('perm.humanTakeover')}
                  icon={<Hand size={11.5} />}
                  onClick={() => void window.intra.agentSession.takeOver()}
                >
                  {t('liveBar.iWillTakeOver')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Square size={10.5} />}
                  onClick={() => void window.intra.agentSession.stop()}
                >
                  {t('common.stop')}
                </Button>
              </div>
            </div>
          ) : showPageResult ? (
            <div className="agent-live-bar live-result" role="status">
              <Check size={14} />
              <strong>{latestStep.actor}</strong>
              <span>{t(`activity.action.${latestStep.action}`)} · {t('activity.status.done')}</span>
              <button type="button" onClick={() => {
                setChatOpen(true);
                setSidebarMode('plan');
              }}>{t('sidebar.tabCollab')} ↗</button>
            </div>
          ) : null}

          {updateInfo?.status === 'update-available' &&
            updateInfo.latestVersion &&
            !updateBannerDismissed && (
              <div className="return-task-banner">
                <span>{t('update.bannerText', { version: updateInfo.latestVersion })}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <Button
                    size="sm"
                    variant="primary"
                    iconRight={<ArrowUpRight size={13} />}
                    onClick={() => void window.intra.updates.openDownload(updateInfo.downloadUrl)}
                  >
                    {t('update.downloadBtn')}
                  </Button>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 24, height: 24 }}
                    aria-label={t('update.dismissAria')}
                    onClick={() => setUpdateBannerDismissed(true)}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>
            )}

          {surface?.kind === 'web' &&
            !activeWebTab?.isNewTab &&
            currentTaskEntry &&
            activeArtifact && (
              <div className="return-task-banner">
                <span>{t('liveBar.returnTaskBanner')}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  iconRight={<ArrowUpRight size={13} />}
                  onClick={() => void switchToTaskTab(currentTaskEntry.task.id)}
                >
                  {t('liveBar.viewFullCompare')}
                </Button>
              </div>
            )}

          {/* Minimalist Start Page: Wordmark + Google Search / URL Bar */}
          {surface?.kind === 'web' && activeWebTab?.isNewTab && (() => {
            const q = startInput.trim();
            const ql = q.toLowerCase();
            const tabMatches = q
              ? realWebTabs
                  .filter(
                    (tab) =>
                      tab.title.toLowerCase().includes(ql) ||
                      tab.url.toLowerCase().includes(ql),
                  )
                  .slice(0, 3)
                  .map((tab) => ({
                    kind: 'tab' as const,
                    key: `tab:${tab.id}`,
                    tabId: tab.id,
                    label: tab.title,
                    meta: tab.url,
                  }))
              : [];
            const remoteItems = q
              ? startRemoteSuggestions.map((text) => ({
                  kind: 'search' as const,
                  key: `g:${text}`,
                  label: text,
                }))
              : [];
            const suggestItems = [...tabMatches, ...remoteItems];
            const showSuggest = startSuggestOpen && suggestItems.length > 0;
            const isUrlLike = startIntent === 'url';

            return (
              <div className="start-page">
                <div className="start-minimal-wrap start-home-wrap">
                  <div className="start-brand">
                    <StartWordmark
                      hasInput={q.length > 0}
                      onInteract={() => startInputRef.current?.focus()}
                    />
                  </div>

                  <div className="start-suggest-wrap">
                    <form
                      className="start-unified-bar"
                      onSubmit={(e) => {
                        if (showSuggest && startSuggestIndex >= 0 && suggestItems[startSuggestIndex]) {
                          e.preventDefault();
                          const item = suggestItems[startSuggestIndex]!;
                          setStartSuggestOpen(false);
                          setStartSuggestIndex(-1);
                          setStartInput('');
                          if (item.kind === 'tab') {
                            void switchToWebTab(item.tabId);
                          } else {
                            void handleNavigateUrl(item.label);
                          }
                          return;
                        }
                        void handleStartUnifiedSubmit(e);
                      }}
                    >
                      {isUrlLike ? (
                        <Globe size={16} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                      ) : (
                        <ActionIcon name="Search" />
                      )}

                      <input
                        ref={startInputRef}
                        autoFocus
                        className="start-unified-input"
                        value={startInput}
                        onFocus={() => setStartSuggestOpen(true)}
                        onBlur={() => {
                          window.setTimeout(() => setStartSuggestOpen(false), 120);
                        }}
                        onChange={(e) => {
                          setStartInput(e.target.value);
                          setStartSuggestOpen(true);
                        }}
                        onKeyDown={(e) => {
                          if (!showSuggest) {
                            if (e.key === 'Escape') {
                              setStartInput('');
                              setStartSuggestOpen(false);
                            }
                            return;
                          }
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setStartSuggestIndex((prev) => (prev + 1) % suggestItems.length);
                          } else if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setStartSuggestIndex(
                              (prev) => (prev - 1 + suggestItems.length) % suggestItems.length,
                            );
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setStartSuggestOpen(false);
                            setStartSuggestIndex(-1);
                          }
                        }}
                        placeholder={t('start.placeholder')}
                      />
                    </form>

                    {showSuggest && (
                      <ul
                        className="start-suggest-list"
                        role="listbox"
                        aria-label={t('start.placeholder')}
                      >
                        {suggestItems.map((item, idx) => (
                          <li key={item.key}>
                            <button
                              type="button"
                              role="option"
                              aria-selected={idx === startSuggestIndex}
                              className={`start-suggest-item ${idx === startSuggestIndex ? 'is-active' : ''}`}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                setStartSuggestOpen(false);
                                setStartSuggestIndex(-1);
                                setStartInput('');
                                if (item.kind === 'tab') {
                                  void switchToWebTab(item.tabId);
                                } else {
                                  void handleNavigateUrl(item.label);
                                }
                              }}
                            >
                              {item.kind === 'tab' ? (
                                <Globe size={13.5} className="start-suggest-icon" />
                              ) : (
                                <Search size={13.5} className="start-suggest-icon" />
                              )}
                              <span className="start-suggest-text">{item.label}</span>
                              {item.kind === 'tab' && (
                                <span className="start-suggest-meta">
                                  {locale === 'en' ? 'Switch to tab' : '切换标签页'}
                                </span>
                              )}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Native Electron WebContentsView */}
          <div
            ref={viewportRef}
            className="web-viewport-slot"
            data-frame-state={viewportFrameState}
            style={
              {
                display:
                  surface?.kind === 'web' && activeWebTab && !activeWebTab.isNewTab
                    ? 'block'
                    : 'none',
                '--intra-frame-color': activeAgentBrand.color,
              } as React.CSSProperties
            }
          >
            {activeWebTab?.crashed && (
              <div className="tab-crash-recovery" role="alert">
                <strong>{t('toolbar.crashTitle')}</strong>
                <p>{t('toolbar.crashHint')}</p>
                <button type="button" disabled={activeWebTab.isLoading}
                  onClick={() => void window.intra.tabs.reload(activeWebTab.id)}>{t('toolbar.reload')}</button>
              </div>
            )}
          </div>

          {/* Full-Width Comparison Matrix View */}
          {surface?.kind === 'task' && currentTaskEntry && (
            <CompareMatrixView
              key={currentTaskEntry.task.id}
              tabs={visibleTabs}
              frozen={Boolean(accessControl.frozen)}
              onRunStarted={(runId) => refreshTasks(currentTaskEntry.task.id, runId)}
              currentTaskEntry={currentTaskEntry}
              currentRun={currentRun}
              activeArtifact={activeArtifact}
              settings={settings}
              researchProgressModel={researchProgressModel}
              elapsedSeconds={elapsedSeconds}
              isRunning={isRunning}
              inspectedEvidence={inspectedEvidence}
              onDismissEvidence={() => setInspectedEvidence(null)}
              onInspectEvidence={(refs, label) => void handleInspectEvidence(refs, label)}
              onJumpToSourceQuote={(sourceId, exactText) =>
                void jumpToSourceQuote(sourceId, exactText)
              }
            />
          )}
        </main>

        {/* RIGHT SIDEBAR: AIRLOCK-FIRST CONTROL PLANE + SECONDARY COMPARE LAB */}
        <aside
          className={`chat-sidebar ${chatOpen ? '' : 'is-collapsed'}`}
          aria-label={t('sidebar.aria')}
          aria-hidden={!chatOpen}
          inert={!chatOpen || undefined}
        >
          <div className="chat-sidebar-inner">
            <div className="chat-header" data-chat={sidebarMode === 'lab'}>
              <SegmentedControl
                aria-label={t('sidebar.viewAria')}
                size="sm"
                variant="tray"
                value={sidebarMode}
                onChange={(v) => setSidebarMode(v as 'plan' | 'lab')}
                options={[
                  {
                    value: 'plan',
                    label:
                      pausedTasks > 0
                        ? `${t('sidebar.tabCollab')} · ${t('spaceTask.paused_human')} ${pausedTasks}`
                        : offeredTasks > 0
                        ? `${t('sidebar.tabCollab')} · ${t('spaceTask.offered')} ${offeredTasks}`
                        : t('sidebar.tabCollab'),
                  },
                  { value: 'lab', label: 'Chat' },
                ]}
              />

              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                {accessControl.pendingPairings.length + accessControl.waitingRequests.length > 0 && (
                  <button
                    type="button"
                    className="approval-pending-pill"
                    aria-label={locale === 'en' ? 'Review pending request' : '查看待审查请求'}
                    onClick={() => {
                      setChatOpen(true);
                      setApprovalModalOpen((open) => !open);
                    }}
                    title={locale === 'en' ? 'Review pending request' : '查看待审查请求'}
                  >
                    {accessControl.pendingPairings.length + accessControl.waitingRequests.length}
                  </button>
                )}
                {accessControl.frozen || agentSession.status === 'running' ? (
                  <button
                    type="button"
                    className="chat-pause-toggle"
                    onClick={() => void handleToggleKillSwitch()}
                    title={
                      accessControl.frozen ? t('toolbar.resumeTooltip') : t('toolbar.freezeTooltip')
                    }
                    aria-label={
                      accessControl.frozen ? t('toolbar.resumeAria') : t('toolbar.freezeAria')
                    }
                    aria-pressed={Boolean(accessControl.frozen)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '3px 7px',
                      borderRadius: 999,
                      border: accessControl.frozen
                        ? '1px solid rgba(239, 68, 68, 0.45)'
                        : '1px solid var(--border)',
                      background: accessControl.frozen
                        ? 'rgba(239, 68, 68, 0.12)'
                        : 'transparent',
                      color: accessControl.frozen ? '#b91c1c' : 'var(--text-secondary)',
                      fontSize: 10.5,
                      fontWeight: 600,
                      lineHeight: '16px',
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                    }}
                  >
                    <ShieldOff size={11.5} />
                    <span>
                      {accessControl.frozen
                        ? t('toolbar.pausedBadge')
                        : locale === 'en'
                          ? 'Pause AI'
                          : '暂停全部 AI'}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void handleToggleKillSwitch()}
                    title={accessControl.frozen ? t('toolbar.resumeTooltip') : t('toolbar.freezeTooltip')}
                    aria-label={accessControl.frozen ? t('toolbar.resumeAria') : t('toolbar.freezeAria')}
                    aria-pressed={Boolean(accessControl.frozen)}
                  >
                    <ActionIcon name="ShieldOff" />
                  </button>
                )}
                <button
                  type="button"
                  className="icon-btn active"
                  style={{ position: 'relative' }}
                  title={t('sidebar.collapseTitle')}
                  aria-label={t('sidebar.collapseTitle')}
                  onClick={() => setChatOpen(false)}
                >
                  <ActionIcon name="PanelRight" />
                  {(accessControl.frozen ||
                    accessControl.waitingRequests.length > 0 ||
                    hasPendingApproval) && (
                    <span
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        top: 5,
                        right: 5,
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: '#d97706',
                      }}
                    />
                  )}
                </button>
              </div>
            </div>

            <div className="sidebar-tab-stage">
              <div
                className="sidebar-tab-pane"
                data-side="left"
                data-active={sidebarMode === 'plan' ? 'true' : 'false'}
                aria-hidden={sidebarMode !== 'plan'}
                inert={sidebarMode !== 'plan' || undefined}
              >
                {activeWebTab && /^https?:\/\//i.test(activeWebTab.sanitizedUrl) && (
                  <ControlReviewCard
                    key={activeWebTab.id + ':' + activeWebTab.documentVersion}
                    tab={activeWebTab}
                    session={agentSession}
                    settings={settings}
                    frozen={Boolean(accessControl.frozen)}
                    onConfigure={() => setSettingsPanel({ tab: 'model' })}
                  />
                )}
                <BrowserTaskSpaces
                  clients={accessControl.pairedClients}
                  frozen={Boolean(accessControl.frozen)}
                  onFollow={(tabId) => {
                    const target = tabs.find((tab) => tab.id === tabId);
                    if (!target) return;
                    setActivePartition(getTabSpaceKey(target));
                    void switchToWebTab(tabId);
                  }}
                />
                <AgentPlanPanel
                  frozen={accessControl.frozen}
                  session={agentSession}
                  actionGraph={actionGraph}
                  taskResults={accessControl.taskResults}
                  activityFeed={accessControl.activityFeed ?? []}
                  activityEvents={activityEvents}
                  activityGap={activityGap}
                  pairedClients={accessControl.pairedClients}
                  onTakeOver={() => void window.intra.agentSession.takeOver()}
                  onResume={handleResumeOrConfirm}
                  onStop={() => void window.intra.agentSession.stop()}
                  onRewind={(stepId) => {
                    const failed = () => toast.error(locale === 'en'
                      ? 'Could not restore this step. Inspect the current page first.'
                      : '无法安全回到此步，请先重新查看页面。');
                    void window.intra.agentSession.rewind(stepId).then(next => {
                      if (next.headStepId === agentSession.headStepId) failed();
                    }, failed);
                  }}
                  onClear={() => void window.intra.agentSession.clear()}
                  onOpenApproval={() => {
                    setChatOpen(true);
                    setApprovalModalOpen(true);
                  }}
                  onLocateEvidence={(id) => void handleLocateActivity(id)}
                  onOpenChatTab={() => setSidebarMode('lab')}
                  onManageAccess={() => {
                    setSettingsPanel({ tab: 'tools' });
                  }}
                />
              </div>
              <div
                className="sidebar-tab-pane"
                data-side="right"
                data-active={sidebarMode === 'lab' ? 'true' : 'false'}
                aria-hidden={sidebarMode !== 'lab'}
                inert={sidebarMode !== 'lab' || undefined}
              >
                {externalApproval && (
                  <div className="chat-external-approval">
                    <PermissionRequest
                      agent={{
                        name:
                          externalApproval.request.agentLabel || externalApproval.request.agentId,
                        model: '@intra/sdk',
                      }}
                      action={t('sidebar.extPermAction')}
                      target={t('sidebar.extPermTarget', { count: externalPreviewItems.length })}
                      toolIcon={<ShieldAlert size={14} />}
                      risk="risky"
                      reason={externalApproval.request.goal}
                      previewTitle={t('sidebar.extPermPreviewTitle')}
                      preview={externalPreviewItems}
                      scopes={['once']}
                      decision={externalApproval.decision}
                      onDecisionChange={async (next) => {
                        if (next !== null) {
                          const req = externalApproval.request;
                          setExternalApproval({ request: req, decision: next });
                          await window.intra.externalIpc.respondApproval(req.approvalId, next.allow);
                          setTimeout(() => setExternalApproval(null), 500);
                          if (next.allow) {
                            setTimeout(async () => {
                              const latest = await window.intra.tasks.list();
                              setTaskEntries(latest);
                              if (latest[0]) await refreshTasks(latest[0].task.id);
                            }, 300);
                          }
                        } else {
                          setExternalApproval(null);
                        }
                      }}
                    />
                  </div>
                )}
                <AgentChatComposerPanel
                  onResumeAccess={() => { if (accessControl.frozen) void handleToggleKillSwitch(); }}
                  denial={denial?.sessionId === agentSession.sessionId ? denial : undefined}
                  onDismissDenial={() => setDenial(undefined)}
                  review={reviewing && !approvalModalOpen && !accessControl.frozen ? (
                    <ApprovalPreviewDrawer key={reviewing.requestId} tabs={tabs}
                      state={{ ...accessControl, waitingRequests: [reviewing], pendingPairings: [], lockedRequests: [],
                        activePreview: accessControl.activePreview?.requestId === reviewing.requestId ? accessControl.activePreview : null }}
                      activeTabId={reviewing.selectedTabId ?? activeWebTab?.id ?? null}
                      onBack={() => setReviewId(null)}
                      onRejected={(_, client, fields) => setDenial({ sessionId: agentSession.sessionId, client, fields })}
                    />
                  ) : null}
                  session={agentSession}
                  models={orderedChatModels}
                  selectedModelId={selectedPresetId}
                  onSelectModel={(id) => void handleQuickModelSelect(id)}
                  activeTab={activeWebTab}
                  tabs={visibleTabs}
                  frozen={Boolean(accessControl.frozen)}
                  isModelConfigured={settings?.mode === 'byok'}
                  onSend={(goal, opts) => void handleSendAgentChat(goal, opts)}
                  onSteer={agentSession.canSteer
                    ? (hint) => void window.intra.agentSession.steer(hint)
                    : undefined}
                  onTakeOver={() => void window.intra.agentSession.takeOver()}
                  onStop={() => void window.intra.agentSession.stop()}
                  onResume={handleResumeOrConfirm}
                  onClear={() => void window.intra.agentSession.clear()}
                  customSystemPrompt={settings?.customSystemPrompt ?? ''}
                  temperature={settings?.temperature ?? 0.1}
                  onInsertContextDivider={() => void window.intra.agentSession.insertContextDivider()}
                  onDeleteMessage={(id) => void window.intra.agentSession.deleteMessage(id)}
                  onSelectMessageVersion={(id, idx) =>
                    void window.intra.agentSession.selectMessageVersion(id, idx)
                  }
                  onEditAndResend={(id, text, opts) => {
                    const targetTabId = activeWebTab?.isNewTab ? undefined : activeWebTab?.id;
                    void window.intra.agentSession.editAndResend(id, text, targetTabId, opts);
                  }}
                  onRegenerateMessage={(id, opts) => {
                    const targetTabId = activeWebTab?.isNewTab ? undefined : activeWebTab?.id;
                    void window.intra.agentSession.regenerateMessage(id, targetTabId, opts);
                  }}
                  onExportMarkdown={(markdown, title) => {
                    void window.intra.agentSession.exportMarkdown(markdown, title).then((res) => {
                      if (res.saved) toast.success(t('toast.exportedChat'));
                    });
                  }}
                  onOpenUrl={(url) => void handleNavigateUrl(url)}
                  onFocusSource={(tabId, quote) => void window.intra.tabs.focusQuote(tabId, quote)}
                  onOpenModelSettings={() => {
                    setSettingsPanel({ tab: 'model' });
                  }}
                  onOpenCollabTab={() => setSidebarMode('plan')}
                  refOverlayActive={Boolean(activeWebTab && refOverlayTabId === activeWebTab.id)}
                  refOverlaySummary={
                    activeWebTab && refOverlayTabId === activeWebTab.id && refOverlay
                      ? locale === 'en'
                        ? `Showing ${refOverlay.safeCount} safe & ${refOverlay.lockedCount} locked controls`
                        : `已标注 ${refOverlay.safeCount} 个安全控件 / ${refOverlay.lockedCount} 个红锁控件`
                      : undefined
                  }
                  onToggleRefOverlay={() => {
                    if (!activeWebTab || activeWebTab.isNewTab) return;
                    const nextEnable = refOverlayTabId !== activeWebTab.id;
                    if (refOverlayTabId && refOverlayTabId !== activeWebTab.id) {
                      void window.intra.tabs.setRefOverlay(refOverlayTabId, false);
                    }
                    void window.intra.tabs.setRefOverlay(activeWebTab.id, nextEnable).then((res) => {
                      if (nextEnable && res.ok) {
                        setRefOverlay({
                          tabId: activeWebTab.id,
                          documentVersion: activeWebTab.documentVersion,
                          safeCount: res.safeCount,
                          lockedCount: res.lockedCount,
                        });
                      } else {
                        setRefOverlay(null);
                      }
                    });
                  }}
                  pendingReadRequests={accessControl.waitingRequests.map((req) => {
                    const tab = tabs.find((x) => x.id === req.selectedTabId);
                    return {
                      requestId: req.requestId,
                      clientLabel: req.clientLabel,
                      pageTitle: tab?.title || activeWebTab?.title || t('liveBar.currentPageFallback'),
                      fields: accessControl.activePreview?.requestId === req.requestId
                        ? accessControl.activePreview.payload?.fieldItems.length : undefined,
                      reason: req.purpose || t('liveBar.currentPageFallback'),
                    };
                  })}
                  onReviewReadRequest={setReviewId}
                  onRejectReadRequest={async (id) => {
                    const req = accessControl.waitingRequests.find(item => item.requestId === id);
                    if (req && await window.intra.accessControl.rejectOrStop(id, 'rejected')) {
                      setDenial({ sessionId: agentSession.sessionId, client: req.clientLabel,
                        fields: accessControl.activePreview?.requestId === id ? accessControl.activePreview.payload?.fieldItems.length : undefined });
                    }
                  }}
                />
              </div>
              {approvalModalOpen &&
                (accessControl.pendingPairings.length > 0 ||
                  accessControl.waitingRequests.length > 0) && (() => {
                  const totalPending =
                    accessControl.pendingPairings.length + accessControl.waitingRequests.length;
                  return (
                    <div
                      className="approval-sidebar-sheet"
                      role="region"
                      aria-label={locale === 'en' ? 'Review pending request' : '审查待处理请求'}
                    >
                      <div className="approval-sidebar-head">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span>{locale === 'en' ? 'Pending approval' : '待审查请求'}</span>
                          {totalPending > 1 && (
                            <span className="approval-sidebar-count">1 / {totalPending}</span>
                          )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          {accessControl.waitingRequests.length > 1 && (
                            <button
                              type="button"
                              className="approval-sidebar-clear"
                              onClick={() => {
                                void Promise.all(
                                  accessControl.waitingRequests.map((r) =>
                                    window.intra.accessControl.rejectOrStop(r.requestId, 'rejected'),
                                  ),
                                );
                              }}
                            >
                              {locale === 'en' ? 'Clear all' : '清空队列'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={t('common.close')}
                            onClick={() => setApprovalModalOpen(false)}
                          >
                            <X size={15} />
                          </button>
                        </div>
                      </div>
                      <div className="approval-sidebar-body">
                        <ApprovalPreviewDrawer
                          state={accessControl}
                          tabs={tabs}
                          activeTabId={activeWebTab?.id ?? null}
                        />
                      </div>
                    </div>
                  );
                })()}
            </div>
          </div>
        </aside>
      </div>

      {settingsPanel && (
        <SettingsModal
          tabs={tabs}
          initialTab={settingsPanel.tab}
          initialPreset={settingsPanel.preset}
          settings={settings}
          onSaved={setSettings}
          accessControl={accessControl}
          onRunDemo={accessControl.frozen || agentSession.takeoverActive ? undefined : handleDemo}
          updateInfo={updateInfo}
          checkingUpdate={checkingUpdate}
          onCheckUpdate={() => void handleCheckUpdate(true)}
          onOpenUpdateDownload={(url) => void window.intra.updates.openDownload(url)}
          onClose={() => setSettingsPanel(null)}
          onReviewPending={() => {
            setChatOpen(true);
            setApprovalModalOpen(true);
          }}
          onOpenAirlockSidebar={() => {
            setSidebarMode('plan');
            setChatOpen(true);
          }}
        />
      )}

      {!settingsOpen && <Toaster position="bottom-right" />}
    </div>
  );
}
