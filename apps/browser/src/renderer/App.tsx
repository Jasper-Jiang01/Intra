import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  Compass,
  Copy,
  CornerDownLeft,
  Download,
  ExternalLink,
  FileText,
  Globe,
  History,
  Loader2,
  Lock,
  MessageSquare,
  Plus,
  Quote,
  RotateCw,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Artifact,
  ComparePlansConstraints,
  Evidence,
  Run,
  RuntimeEvent,
} from '@intra/runtime';
import type {
  AccessControlStateView,
  BrowserTabInfo,
  ModelSettingsView,
  PendingExternalApproval,
  TaskListEntry,
} from '../shared/ipc-types.ts';
import { ApprovalPreviewDrawer } from '@/components/ApprovalPreviewDrawer';

import { Badge } from '@/components/ui/badge-clean';
import { Button } from '@/components/ui/button-clean';
import { ChatComposer, type ChatModel } from '@/components/ui/chat-composer-clean';
import {
  CitedAnswer,
  type CitedSegment,
  type CitedSource,
} from '@/components/ui/cited-answer-clean';
import {
  DeepResearchProgress,
  type ResearchSection,
  type ResearchSource,
} from '@/components/ui/deep-research-progress-clean';
import { Kbd } from '@/components/ui/kbd-clean';
import { MessageActions } from '@/components/ui/message-actions-clean';
import {
  PermissionRequest,
  type PermissionDecision,
} from '@/components/ui/permission-request-clean';
import { SegmentedControl } from '@/components/ui/segmented-control-clean';
import { Select } from '@/components/ui/select-clean';
import { TextField } from '@/components/ui/text-field-clean';
import { ThinkingLoader } from '@/components/ui/thinking-loader-clean';
import { Toaster, toast } from '@/components/ui/toaster-clean';
import {
  ToolCallCard,
  ToolCallGroup,
  type ToolCallStatus,
} from '@/components/ui/tool-call-card-clean';

type ActiveSurface =
  | { kind: 'web'; tabId: string }
  | { kind: 'task'; taskId: string };

interface ExternalApprovalEntry {
  request: PendingExternalApproval;
  decision: PermissionDecision | null;
}

interface DerivedToolCallItem {
  id: string;
  name: string;
  summary: string;
  status: ToolCallStatus;
  startedAt?: number;
  duration?: number;
  args?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: string;
}

interface ModelPreset {
  id: string;
  name: string;
  description: string;
  mode: 'fixture' | 'byok';
  baseUrl: string;
  modelId: string;
  requiresKey: boolean;
}

const MODEL_PRESETS: ModelPreset[] = [
  {
    id: 'fixture',
    name: '离线引擎 (免Key)',
    description: '本地确定性提取与核算，开箱即用',
    mode: 'fixture',
    baseUrl: 'https://api.openai.com/v1',
    modelId: 'intra-local-engine',
    requiresKey: false,
  },
  {
    id: 'openai',
    name: 'GPT-4o mini',
    description: 'OpenAI · 速度快、结构化提取稳定',
    mode: 'byok',
    baseUrl: 'https://api.openai.com/v1',
    modelId: 'gpt-4o-mini',
    requiresKey: true,
  },
  {
    id: 'gemini',
    name: 'Gemini 2.5 Flash',
    description: 'Google · 适合多网页长文本提炼',
    mode: 'byok',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    modelId: 'gemini-2.5-flash',
    requiresKey: true,
  },
  {
    id: 'deepseek',
    name: 'DeepSeek V3',
    description: 'DeepSeek · 中文理解与对比强',
    mode: 'byok',
    baseUrl: 'https://api.deepseek.com/v1',
    modelId: 'deepseek-chat',
    requiresKey: true,
  },
  {
    id: 'ollama',
    name: '本地 Ollama',
    description: '本机 localhost:11434 私有免费推理',
    mode: 'byok',
    baseUrl: 'http://localhost:11434/v1',
    modelId: 'qwen2.5:7b',
    requiresKey: false,
  },
  {
    id: 'custom',
    name: '自定义模型 / Key…',
    description: '配置任意兼容接口与 API 密钥',
    mode: 'byok',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelId: '',
    requiresKey: true,
  },
];

const QUICK_SITES = [
  { name: 'GitHub', url: 'https://github.com/trending' },
  { name: 'Hacker News', url: 'https://news.ycombinator.com' },
  { name: 'Product Hunt', url: 'https://www.producthunt.com' },
  { name: 'Wikipedia', url: 'https://zh.wikipedia.org' },
  { name: 'MDN', url: 'https://developer.mozilla.org' },
];

const STARTER_PROMPTS = [
  '给 12 人团队挑一个支持访客且可以按月付款的方案，月预算 1200 元',
  '对比当前打开网页的核心定位、关键亮点与限制注意事项',
  '提炼页面里的计费规则、最低席位要求与容易踩坑的隐藏条款',
];

function parseSiteDomain(rawUrl: string, fallback: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '') || fallback;
  } catch {
    return fallback;
  }
}

function detectPresetId(settings: ModelSettingsView | null): string {
  if (!settings || settings.mode === 'fixture') return 'fixture';
  const found = MODEL_PRESETS.find(
    (p) =>
      p.id !== 'fixture' &&
      p.id !== 'custom' &&
      settings.baseUrl.startsWith(p.baseUrl) &&
      settings.modelId === p.modelId,
  );
  return found ? found.id : 'custom';
}

/** Determine whether user input in the Start Page Unified Bar is a URL, a Web Search, or an Agent Task */
function classifyStartInput(raw: string, openWebCount: number): 'url' | 'search' | 'agent' {
  const trimmed = raw.trim();
  if (!trimmed) return 'search';
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('file://') ||
    /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(\/.*)?$/.test(trimmed)
  ) {
    return 'url';
  }
  const hasTaskSignal =
    /(对比|比较|总结|提炼|挑|选出|推荐|预算|哪家|哪个好|分析这|帮我)/.test(trimmed) ||
    (openWebCount > 0 && /[？?]/.test(trimmed));
  return hasTaskSignal ? 'agent' : 'search';
}

function parseConversationalConstraintPatch(
  text: string,
  current: ComparePlansConstraints,
): Partial<ComparePlansConstraints> | null {
  const isShortAdjustment =
    text.length <= 42 &&
    /(改|换|如果|若是|变成|调|放宽|降到|升到|试试|呢|席|人|预算|年付|月付|访客)/.test(text) &&
    !/(对比这|总结这|读取|新网页)/.test(text);

  if (!isShortAdjustment) return null;

  const patch: Partial<ComparePlansConstraints> = {};
  let matched = false;

  const seatMatch = text.match(/(\d+)\s*(?:个人|人|席)/);
  if (seatMatch?.[1]) {
    patch.seats = Math.max(1, Number(seatMatch[1]));
    matched = true;
  }

  const budgetMatch =
    text.match(/预算[^\d]*(\d+)/) ??
    (!seatMatch ? text.match(/(\d{3,6})\s*(?:元|块)/) : null);
  if (budgetMatch?.[1]) {
    patch.monthly_budget_cny = Math.max(50, Number(budgetMatch[1]));
    matched = true;
  }

  if (/(按年|年付)/.test(text)) {
    patch.billing = 'annual';
    matched = true;
  } else if (/(按月|月付)/.test(text)) {
    patch.billing = 'monthly';
    matched = true;
  } else if (/(不限周期|周期不限)/.test(text)) {
    patch.billing = 'any';
    matched = true;
  }

  if (/(不要访客|无需访客|不需要访客|去掉访客)/.test(text)) {
    patch.required_features = current.required_features.filter((f) => f !== 'guests');
    matched = true;
  } else if (/(要访客|支持访客|加上访客)/.test(text)) {
    patch.required_features = Array.from(new Set([...current.required_features, 'guests']));
    matched = true;
  }

  return matched ? patch : null;
}

function describeRunPrompt(
  taskGoal: string,
  run: Run,
  index: number,
  customPrompt?: string,
): string {
  if (customPrompt) return customPrompt;
  if (index === 0) return taskGoal;
  const c = run.constraints;
  const cycle =
    c.billing === 'monthly' ? '必须月付' : c.billing === 'annual' ? '按年付' : '周期不限';
  const guests = c.required_features.includes('guests') ? '需支持访客' : '不限访客';
  return `调整条件重算：${c.seats} 人 · 月预算 ¥${c.monthly_budget_cny} · ${cycle} · ${guests}`;
}

function buildToolCallItems(events: RuntimeEvent[]): DerivedToolCallItem[] {
  const items: DerivedToolCallItem[] = [];
  const stepIndex = new Map<string, number>();

  for (const ev of events) {
    const ts = Date.parse(ev.timestamp) || Date.now();
    const p = ev.payload ?? {};

    if (ev.type === 'step.started' || ev.type === 'step.succeeded' || ev.type === 'step.failed') {
      const stepId = String(p.stepId ?? `seq_${ev.seq}`);
      const kind = String(p.kind ?? 'step');
      const sourceLabel = String(p.sourceTitle ?? p.sourceId ?? '运行时');

      const toolName =
        kind === 'capture'
          ? 'read_webpage'
          : kind === 'extract'
            ? 'extract_quotes'
            : kind === 'calculate'
              ? 'evaluate_rules'
              : 'verify_report';

      const existingIdx = stepIndex.get(stepId);
      if (ev.type === 'step.started') {
        const entry: DerivedToolCallItem = {
          id: stepId,
          name: toolName,
          summary: sourceLabel,
          status: 'running',
          startedAt: ts,
          args: { step: kind, page: sourceLabel },
        };
        if (existingIdx !== undefined) items[existingIdx] = entry;
        else {
          stepIndex.set(stepId, items.length);
          items.push(entry);
        }
      } else {
        const prev = existingIdx !== undefined ? items[existingIdx] : undefined;
        const startedAt = prev?.startedAt ?? ts;
        const duration = Math.max(1, ts - startedAt);
        const updated: DerivedToolCallItem = {
          id: stepId,
          name: toolName,
          summary: sourceLabel,
          status: ev.type === 'step.succeeded' ? 'success' : 'error',
          startedAt,
          duration,
          args: prev?.args ?? { step: kind, page: sourceLabel },
          result:
            ev.type === 'step.succeeded' ? { status: 'ok', seq: ev.seq } : undefined,
          error:
            ev.type === 'step.failed'
              ? String(p.error ?? p.reason ?? '执行异常')
              : undefined,
        };
        if (existingIdx !== undefined) items[existingIdx] = updated;
        else {
          stepIndex.set(stepId, items.length);
          items.push(updated);
        }
      }
    } else if (ev.type === 'permission.denied') {
      items.push({
        id: `perm_${ev.seq}`,
        name: 'permission_guard',
        summary:
          p.reason === 'prompt_injection_ignored'
            ? '已拦截网页提示注入'
            : '页面跳转后旧授权自动失效',
        status: 'error',
        startedAt: ts,
        duration: 1,
        error: String(p.reason ?? 'permission_denied'),
      });
    } else if (ev.type === 'budget.exceeded') {
      items.push({
        id: `budget_${ev.seq}`,
        name: 'budget_guard',
        summary: '达到单次模型调用上限',
        status: 'error',
        startedAt: ts,
        duration: 1,
        error: 'budget.exceeded',
      });
    }
  }

  return items;
}

export function App() {
  const [tabs, setTabs] = useState<BrowserTabInfo[]>([]);
  const [surface, setSurface] = useState<ActiveSurface | null>(null);
  const [addressInput, setAddressInput] = useState('');
  const [startInput, setStartInput] = useState('');

  // Browser-first: clean full-width New Tab on cold launch; Chat sidebar opens on demand (⌘K / task / button)
  const [chatOpen, setChatOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  // Tasks & Runs
  const [taskEntries, setTaskEntries] = useState<TaskListEntry[]>([]);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeArtifact, setActiveArtifact] = useState<Artifact | null>(null);
  const [evidenceMap, setEvidenceMap] = useState<Record<string, Evidence>>({});
  const [runEvents, setRunEvents] = useState<RuntimeEvent[]>([]);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [runPromptLabels, setRunPromptLabels] = useState<Record<string, string>>({});
  const [inspectedEvidence, setInspectedEvidence] = useState<{
    evidence: Evidence;
    contextNote?: string;
  } | null>(null);

  // Model & API Key Settings modal
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'model' | 'dev'>('model');
  const [settings, setSettings] = useState<ModelSettingsView | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('fixture');
  const [settingsMode, setSettingsMode] = useState<'fixture' | 'byok'>('fixture');
  const [settingsBaseUrl, setSettingsBaseUrl] = useState('https://api.openai.com/v1');
  const [settingsModelId, setSettingsModelId] = useState('gpt-4o-mini');
  const [settingsApiKey, setSettingsApiKey] = useState('');

  // External SDK approval inline in chat
  const [externalApproval, setExternalApproval] = useState<ExternalApprovalEntry | null>(null);
  const [accessControl, setAccessControl] = useState<AccessControlStateView>({
    pendingPairings: [],
    pairedClients: [],
    waitingRequests: [],
    lockedRequests: [],
    activePreview: null,
    deliveryAudits: [],
    pairClaudeCmd: '',
    pairCursorCmd: '',
  });

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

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
      setSelectedPresetId(detectPresetId(s));

      const existing = await window.intra.tasks.list();
      setTaskEntries(existing);

      const cp = await window.intra.accessControl.getState();
      setAccessControl(cp);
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
      setExternalApproval({ request: req, decision: null });
      setChatOpen(true);
    });

    const unsubControlPlane = window.intra.accessControl.onStateUpdated((nextState) => {
      setAccessControl(nextState);
      if (nextState.pendingPairings.length > 0 || nextState.waitingRequests.length > 0) {
        setChatOpen(true);
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'j')) {
        e.preventDefault();
        setChatOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 't') {
        e.preventDefault();
        void window.intra.tabs.create();
      } else if (e.key === 'Escape') {
        setSettingsOpen(false);
        setHistoryOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      unsubTabs();
      unsubEvents();
      unsubApproval();
      unsubControlPlane();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [refreshTasks]);

  const activeWebTab = useMemo(
    () => (surface?.kind === 'web' ? tabs.find((t) => t.id === surface.tabId) ?? null : null),
    [surface, tabs],
  );

  const realWebTabs = useMemo(() => tabs.filter((t) => !t.isNewTab), [tabs]);
  const selectedTabs = useMemo(() => realWebTabs.filter((t) => t.selectedForTask), [realWebTabs]);

  const syncWebViewBounds = useCallback(() => {
    const el = viewportRef.current;
    const isRealWebVisible =
      surface?.kind === 'web' &&
      Boolean(activeWebTab && !activeWebTab.isNewTab) &&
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
  }, [activeWebTab, settingsOpen, surface]);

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
  }, [syncWebViewBounds, chatOpen]);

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

  const toolCalls = useMemo(() => buildToolCallItems(runEvents), [runEvents]);

  const researchProgressModel = useMemo(() => {
    const taskSources = currentTaskEntry?.task.sources ?? [];
    const dims = currentRun?.constraints.dimensions ?? [
      '核心定位',
      '关键能力与亮点',
      '限制与注意事项',
    ];
    const sectionTitles =
      currentTaskEntry?.task.template === 'web_research.v1'
        ? dims
        : ['采集候选页面快照', '提取价格与席位条款', '确定性规则核算与核验'];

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
  }, [currentRun, currentTaskEntry, isRunning, runEvents]);

  const citedDeliverable = useMemo<{
    sources: CitedSource[];
    segments: CitedSegment[];
    pagesRead: number;
  } | null>(() => {
    if (!activeArtifact) return null;

    if (activeArtifact.researchJson) {
      const rj = activeArtifact.researchJson;
      const sources: CitedSource[] = rj.pages.map((p) => {
        const firstEvId =
          p.overview_evidence_refs[0] ??
          p.findings.find((f) => f.evidence_refs.length > 0)?.evidence_refs[0];
        const ev = firstEvId ? evidenceMap[firstEvId] : undefined;
        return {
          id: p.source,
          title: p.title,
          site: parseSiteDomain(p.url, p.title),
          url: p.url,
          quote: ev?.quote ?? p.overview,
          date: ev
            ? new Date(ev.capturedAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })
            : undefined,
        };
      });

      const segments: CitedSegment[] = [
        { text: `${rj.headline}。` },
        ...rj.pages.map((p, idx) => ({
          text: `${idx === 0 ? '' : ' '}${p.title}：${p.overview}`,
          cite: [p.source],
          paragraph: idx === 0,
        })),
      ];

      return { sources, segments, pagesRead: rj.verified_sources.length };
    }

    const sj = activeArtifact.summaryJson;
    const taskSources = currentTaskEntry?.task.sources ?? [];
    const sources: CitedSource[] = sj.candidates.map((cand) => {
      const srcMeta = taskSources.find((s) => s.sourceId === cand.source);
      const firstEvId = cand.evidence_refs[0];
      const ev = firstEvId ? evidenceMap[firstEvId] : undefined;
      return {
        id: cand.source,
        title: cand.plan_name,
        site: srcMeta ? parseSiteDomain(srcMeta.url, cand.plan_name) : cand.plan_name,
        url: srcMeta?.url,
        quote: ev?.quote,
        date: ev
          ? new Date(ev.capturedAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })
          : undefined,
      };
    });

    const segments: CitedSegment[] = [];
    if (sj.recommendation) {
      const recCand = sj.candidates.find((c) => c.source === sj.recommendation?.source);
      segments.push({
        text: `推荐选择「${recCand?.plan_name ?? sj.recommendation.source}」，月均成本 ¥${sj.recommendation.monthly_cny.toLocaleString()}（公式：${sj.recommendation.calculation}）。`,
        cite: [sj.recommendation.source],
      });
    } else {
      segments.push({
        text: '在当前席位与预算条件下，暂无方案同时满足全部硬性要求。',
      });
    }

    sj.candidates.forEach((cand, idx) => {
      const costText =
        cand.monthly_cny !== null
          ? `¥${cand.monthly_cny.toLocaleString()}/月`
          : cand.annual_cny !== null
            ? `¥${cand.annual_cny.toLocaleString()}/年`
            : '价格未公开';
      segments.push({
        text: `${idx === 0 ? '' : ' '}${cand.plan_name}（${costText}）：${cand.reason}。`,
        cite: cand.evidence_refs.length > 0 ? [cand.source] : undefined,
        paragraph: idx === 0,
      });
    });

    return { sources, segments, pagesRead: sj.verified_sources.length };
  }, [activeArtifact, currentTaskEntry?.task.sources, evidenceMap]);

  const orderedChatModels: ChatModel[] = useMemo(() => {
    const mapped: ChatModel[] = MODEL_PRESETS.map((p) => ({
      id: p.id,
      name:
        p.id === 'custom' && settings?.mode === 'byok' && detectPresetId(settings) === 'custom'
          ? settings.modelId
          : p.name,
      description: p.description,
    }));
    const activeIdx = mapped.findIndex((m) => m.id === selectedPresetId);
    if (activeIdx <= 0) return mapped;
    const chosen = mapped[activeIdx]!;
    return [chosen, ...mapped.slice(0, activeIdx), ...mapped.slice(activeIdx + 1)];
  }, [selectedPresetId, settings]);

  const switchToWebTab = async (tabId: string) => {
    setSurface({ kind: 'web', tabId });
    await window.intra.tabs.activate(tabId);
    const t = tabs.find((x) => x.id === tabId);
    if (t) setAddressInput(t.isNewTab ? '' : t.url);
  };

  const switchToTaskTab = async (taskId: string, runId?: string) => {
    await window.intra.tabs.activate(null);
    setSurface({ kind: 'task', taskId });
    setChatOpen(true);
    await refreshTasks(taskId, runId);
  };

  const handleNavigateUrl = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    if (surface?.kind === 'web' && activeWebTab) {
      await window.intra.tabs.navigate(activeWebTab.id, trimmed);
    } else {
      const created = await window.intra.tabs.create(trimmed);
      setSurface({ kind: 'web', tabId: created.id });
    }
  };

  const handleChatSend = async (rawMessage: string, explicitTabIds?: string[]) => {
    const text = rawMessage.trim();
    if (!text || isRunning) return;

    setChatOpen(true);

    if (
      currentTaskEntry &&
      currentRun &&
      currentTaskEntry.task.template === 'compare_plans.v1' &&
      !explicitTabIds
    ) {
      const patch = parseConversationalConstraintPatch(text, currentRun.constraints);
      if (patch) {
        const { runId } = await window.intra.tasks.rerun({
          taskId: currentTaskEntry.task.id,
          changes: patch,
          reuseFacts: true,
        });
        setRunPromptLabels((prev) => ({ ...prev, [runId]: text }));
        await refreshTasks(currentTaskEntry.task.id, runId);
        return;
      }
    }

    let targetIds =
      explicitTabIds ??
      (selectedTabs.length > 0
        ? selectedTabs.map((t) => t.id)
        : activeWebTab && !activeWebTab.isNewTab
          ? [activeWebTab.id]
          : realWebTabs.slice(0, 5).map((t) => t.id));

    if (targetIds.length === 0) {
      if (/(12\s*人|预算|方案|定价)/.test(text)) {
        const sampleTabs = await window.intra.tabs.openBenchmarkSample();
        targetIds = sampleTabs.map((t) => t.id);
        await new Promise((r) => window.setTimeout(r, 320));
      } else {
        toast.info('请先打开至少一个网页', {
          description: '也可以点击「示例：3 页定价对比」直接体验',
        });
        return;
      }
    }

    const seatMatch = text.match(/(\d+)\s*(?:个人|人|席)/);
    const budgetMatch = text.match(/预算[^\d]*(\d+)/) ?? text.match(/(\d{3,6})\s*元/);

    const constraints: ComparePlansConstraints = {
      seats: seatMatch?.[1] ? Math.max(1, Number(seatMatch[1])) : 12,
      monthly_budget_cny: budgetMatch?.[1] ? Math.max(50, Number(budgetMatch[1])) : 1200,
      billing: /(按年|年付)/.test(text) ? 'annual' : 'monthly',
      required_features: /(不要访客|无需访客)/.test(text) ? [] : ['guests'],
      dimensions: ['核心定位', '关键能力与亮点', '限制与注意事项'],
    };

    try {
      setInspectedEvidence(null);
      const { taskId, runId } = await window.intra.tasks.createFromSelectedTabs({
        goal: text,
        tabIds: targetIds,
        constraints,
      });
      setRunPromptLabels((prev) => ({ ...prev, [runId]: text }));
      await refreshTasks(taskId, runId);
    } catch (err) {
      toast.error('发送失败', {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // Smart Unified Start Bar submit: URL/Search opens webpage; Task instruction wakes Chat & runs!
  const handleStartUnifiedSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = startInput.trim();
    if (!trimmed) return;

    const intent = classifyStartInput(trimmed, realWebTabs.length);
    setStartInput('');

    if (intent === 'agent') {
      await handleChatSend(trimmed);
    } else {
      await handleNavigateUrl(trimmed);
    }
  };

  const handleQuickModelSelect = async (presetId: string) => {
    const preset = MODEL_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;

    setSelectedPresetId(preset.id);

    if (preset.mode === 'fixture') {
      const updated = await window.intra.settings.update({
        mode: 'fixture',
        baseUrl: settingsBaseUrl,
        modelId: settingsModelId,
      });
      setSettings(updated);
      setSettingsMode('fixture');
      toast.success('已切换至离线演示引擎');
      return;
    }

    setSettingsMode('byok');
    setSettingsBaseUrl(preset.baseUrl);
    if (preset.modelId) setSettingsModelId(preset.modelId);

    if (!preset.requiresKey) {
      const updated = await window.intra.settings.update({
        mode: 'byok',
        baseUrl: preset.baseUrl,
        modelId: preset.modelId,
      });
      setSettings(updated);
      toast.success(`已切换至 ${preset.name}`);
      return;
    }

    if (settings?.hasApiKey && preset.id !== 'custom') {
      const updated = await window.intra.settings.update({
        mode: 'byok',
        baseUrl: preset.baseUrl,
        modelId: preset.modelId,
      });
      setSettings(updated);
      toast.success(`已切换至 ${preset.name}`);
      return;
    }

    setSettingsTab('model');
    setSettingsOpen(true);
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
    setSelectedPresetId(detectPresetId(updated));
    setSettingsApiKey('');
    setSettingsOpen(false);
    toast.success(
      updated.mode === 'byok' ? `已启用模型：${updated.modelId}` : '已切换为离线演示引擎',
    );
  };

  const handleInspectEvidence = async (evidenceIds: string[], contextNote?: string) => {
    const firstId = evidenceIds[0];
    if (!firstId) return;
    try {
      const ev = evidenceMap[firstId] ?? (await window.intra.evidence.get(firstId));
      setInspectedEvidence({ evidence: ev, contextNote });
    } catch {
      toast.error('读取证据摘录失败');
    }
  };

  const jumpToSourceQuote = async (sourceId: string, exactText?: string) => {
    const tabExists = tabs.some((t) => t.id === sourceId);
    if (!tabExists) {
      toast.info('原网页标签已关闭，当前展示的是保存的快照引文');
      return;
    }
    setSurface({ kind: 'web', tabId: sourceId });
    const found = await window.intra.tabs.focusQuote(sourceId, exactText);
    toast.success(found ? '已在左侧网页定位并高亮该句原文' : '已切换至对应网页');
  };

  const externalPreviewItems = useMemo(() => {
    if (!externalApproval) return [];
    return externalApproval.request.sourceIds.map((sid) => {
      const matchedTab = tabs.find((t) => t.id === sid);
      return {
        id: sid,
        label: matchedTab?.title || `标签页 ${sid}`,
        meta: matchedTab
          ? parseSiteDomain(matchedTab.sanitizedUrl || matchedTab.url, '只读快照')
          : '只读快照',
      };
    });
  }, [externalApproval, tabs]);

  const hasPendingApproval = Boolean(externalApproval && externalApproval.decision === null);
  const startIntent = classifyStartInput(startInput, realWebTabs.length);

  return (
    <div className="app-shell">
      {/* 1. Top macOS Tab Strip */}
      <div className="tab-bar">
        {tabs.map((tab) => {
          const isActive = surface?.kind === 'web' && surface.tabId === tab.id;
          const handleTabKey = (e: React.KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void switchToWebTab(tab.id);
            }
          };
          return (
            <div
              key={tab.id}
              role="tab"
              tabIndex={0}
              aria-selected={isActive}
              onKeyDown={handleTabKey}
              className={`tab-pill ${isActive ? 'active' : ''}`}
              onClick={() => void switchToWebTab(tab.id)}
            >
              {tab.isLoading ? (
                <Loader2 size={13} className="spin" style={{ flexShrink: 0 }} />
              ) : tab.isNewTab ? (
                <Compass size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
              ) : tab.faviconUrl ? (
                <img src={tab.faviconUrl} alt="" className="tab-favicon" />
              ) : (
                <Globe size={13} style={{ flexShrink: 0, opacity: 0.65 }} />
              )}

              <span className="tab-label">{tab.title || '新标签页'}</span>

              {tab.selectedForTask && <span className="tab-context-dot" title="已关联至对话" />}

              <button
                type="button"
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
          type="button"
          className="icon-btn"
          style={{ width: 28, height: 28, flexShrink: 0 }}
          title="新建标签页 (⌘T)"
          onClick={() => void window.intra.tabs.create()}
        >
          <Plus size={15} />
        </button>

        {currentTaskEntry && (
          <button
            type="button"
            className={`tab-pill task-pill ${
              surface?.kind === 'task' && surface.taskId === currentTaskEntry.task.id
                ? 'active'
                : ''
            }`}
            onClick={() => void switchToTaskTab(currentTaskEntry.task.id)}
          >
            <FileText size={13} style={{ flexShrink: 0 }} />
            <span className="tab-label" style={{ maxWidth: 160 }}>
              对比表 · {currentTaskEntry.task.goal}
            </span>
          </button>
        )}
      </div>

      {/* 2. Browser Address Toolbar */}
      <div className="toolbar">
        <div className="nav-group">
          <button
            type="button"
            className="icon-btn"
            disabled={!activeWebTab?.canGoBack}
            onClick={() => activeWebTab && void window.intra.tabs.goBack(activeWebTab.id)}
            title="后退"
          >
            <ArrowLeft size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={!activeWebTab?.canGoForward}
            onClick={() => activeWebTab && void window.intra.tabs.goForward(activeWebTab.id)}
            title="前进"
          >
            <ArrowRight size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={!activeWebTab || activeWebTab.isNewTab}
            onClick={() => activeWebTab && void window.intra.tabs.reload(activeWebTab.id)}
            title="刷新"
          >
            <RotateCw size={14} className={activeWebTab?.isLoading ? 'spin' : ''} />
          </button>
        </div>

        <form
          className="omnibox"
          onSubmit={(e) => {
            e.preventDefault();
            void handleNavigateUrl(addressInput);
          }}
        >
          {surface?.kind === 'task' ? (
            <FileText size={13.5} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
          ) : activeWebTab?.isNewTab ? (
            <Search size={13.5} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          ) : activeWebTab?.url.startsWith('https://') ? (
            <Lock size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          ) : (
            <Globe size={13.5} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          )}

          <input
            className="omnibox-input"
            value={
              surface?.kind === 'task'
                ? `对比详情表：${currentTaskEntry?.task.goal ?? ''}`
                : addressInput
            }
            readOnly={surface?.kind === 'task'}
            onChange={(e) => setAddressInput(e.target.value)}
            placeholder="输入网址或搜索词…"
          />

          {surface?.kind === 'web' && activeWebTab && !activeWebTab.isNewTab && (
            <button
              type="button"
              className={`context-chip ${activeWebTab.selectedForTask ? 'selected' : ''}`}
              onClick={() => void window.intra.tabs.toggleSelected(activeWebTab.id)}
            >
              {activeWebTab.selectedForTask ? <Check size={11} /> : <Plus size={11} />}
              <span>{activeWebTab.selectedForTask ? '已加入对话' : '加入对话'}</span>
            </button>
          )}
        </form>

        <button
          type="button"
          className={`agent-toggle-btn ${chatOpen ? 'open' : ''}`}
          onClick={() => setChatOpen((v) => !v)}
          title="展开或收起右侧对话 (⌘K)"
        >
          <MessageSquare size={13.5} />
          <span>对话</span>
          {hasPendingApproval && <Badge tone="warning" dot>待审批</Badge>}
          <Kbd keys={['mod', 'K']} />
        </button>

        {activeWebTab?.isLoading && <div className="loading-line" />}
      </div>

      {/* 3. Main Body */}
      <div className="workspace-body">
        <main className="center-stage">
          {surface?.kind === 'web' &&
            !activeWebTab?.isNewTab &&
            currentTaskEntry &&
            activeArtifact && (
              <div className="return-task-banner">
                <span>正在浏览原网页 · 可随时切回完整对比表</span>
                <Button
                  size="sm"
                  variant="secondary"
                  iconRight={<ArrowUpRight size={13} />}
                  onClick={() => void switchToTaskTab(currentTaskEntry.task.id)}
                >
                  查看完整对比表
                </Button>
              </div>
            )}

          {/* Minimalist Browser-First Start Page: Wordmark + ONE Smart Unified Bar + Quiet Pills */}
          {surface?.kind === 'web' && activeWebTab?.isNewTab && (
            <div className="start-page">
              <div className="start-minimal-wrap">
                <div className="start-wordmark">Intra</div>

                <form className="start-unified-bar" onSubmit={(e) => void handleStartUnifiedSubmit(e)}>
                  {startIntent === 'agent' ? (
                    <Sparkles size={16} style={{ color: 'var(--text)', flexShrink: 0 }} />
                  ) : startIntent === 'url' ? (
                    <Globe size={16} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                  ) : (
                    <Search size={16} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                  )}

                  <input
                    autoFocus
                    className="start-unified-input"
                    value={startInput}
                    onChange={(e) => setStartInput(e.target.value)}
                    placeholder={
                      realWebTabs.length > 0
                        ? `输入网址搜索，或直接针对已开的 ${realWebTabs.length} 个网页提问…`
                        : '输入网址、搜索词，或直接描述你想对比的方案…'
                    }
                  />

                  {startInput.trim().length > 0 && (
                    <button type="submit" className="start-submit-btn">
                      <span>
                        {startIntent === 'agent'
                          ? '问 Intra'
                          : startIntent === 'url'
                            ? '前往'
                            : '搜索'}
                      </span>
                      <CornerDownLeft size={12} />
                    </button>
                  )}
                </form>

                <div className="start-pill-row">
                  {QUICK_SITES.map((site) => (
                    <button
                      key={site.url}
                      type="button"
                      className="start-site-pill"
                      onClick={() =>
                        activeWebTab && void window.intra.tabs.navigate(activeWebTab.id, site.url)
                      }
                    >
                      {site.name}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="start-site-pill demo-pill"
                    onClick={() =>
                      void handleChatSend(
                        '给 12 人团队挑一个支持访客且可以按月付款的方案，月预算 1200 元',
                      )
                    }
                  >
                    <Sparkles size={11.5} />
                    <span>示例：3 页定价对比</span>
                  </button>
                </div>

                {/* Returning-user value: quiet 1-line resume list ONLY when past tasks exist */}
                {taskEntries.length > 0 && (
                  <div className="start-recent-list">
                    <div
                      className="muted"
                      style={{ fontSize: 11, padding: '0 10px 4px', fontWeight: 500 }}
                    >
                      最近查证
                    </div>
                    {taskEntries.slice(0, 3).map((entry) => (
                      <button
                        key={entry.task.id}
                        type="button"
                        className="start-recent-item"
                        onClick={() => {
                          setChatOpen(true);
                          void refreshTasks(entry.task.id);
                        }}
                      >
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {entry.task.goal}
                        </span>
                        <span className="muted" style={{ fontSize: 11, flexShrink: 0 }}>
                          {entry.task.sources.length} 页 · v{entry.runs.length}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Native Electron WebContentsView */}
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

          {/* Full-Width Comparison Matrix View */}
          {surface?.kind === 'task' && currentTaskEntry && (
            <div className="task-stage">
              <div className="task-stage-inner">
                <div className="field-row" style={{ flexWrap: 'wrap', gap: 12 }}>
                  <div>
                    <h2 style={{ fontSize: 19, fontWeight: 700 }}>{currentTaskEntry.task.goal}</h2>
                    {currentRun && (
                      <p className="muted" style={{ marginTop: 4 }}>
                        版本 v{currentRun.version} · 已核对 {currentTaskEntry.task.sources.length} 个网页 ·
                        可在右侧对话框继续追问（如“改成 13 人试试”）
                      </p>
                    )}
                  </div>

                  {activeArtifact && (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Copy size={13} />}
                        onClick={() => {
                          void navigator.clipboard.writeText(activeArtifact.markdown);
                          toast.success('已复制 Markdown');
                        }}
                      >
                        复制
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<Download size={13} />}
                        onClick={async () => {
                          const res = await window.intra.artifacts.exportMarkdown(
                            activeArtifact.id,
                          );
                          if (res.saved) {
                            toast.success('已导出 Markdown', { description: res.filePath });
                          }
                        }}
                      >
                        导出报告
                      </Button>
                    </div>
                  )}
                </div>

                {inspectedEvidence && (
                  <div className="panel-section" style={{ background: 'var(--surface-subtle)' }}>
                    <div className="field-row">
                      <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                        <Quote size={13.5} />
                        <span>网页原文依据</span>
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <Button
                          size="sm"
                          variant="primary"
                          iconRight={<ExternalLink size={12} />}
                          onClick={() =>
                            void jumpToSourceQuote(
                              inspectedEvidence.evidence.sourceId,
                              inspectedEvidence.evidence.locator.exactText,
                            )
                          }
                        >
                          在原网页高亮定位
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setInspectedEvidence(null)}
                        >
                          收起
                        </Button>
                      </div>
                    </div>
                    <blockquote
                      style={{
                        paddingLeft: 10,
                        borderLeft: '2.5px solid var(--accent)',
                        fontSize: 13,
                      }}
                    >
                      “{inspectedEvidence.evidence.quote}”
                    </blockquote>
                  </div>
                )}

                {!activeArtifact ? (
                  <DeepResearchProgress
                    question={currentTaskEntry.task.goal}
                    agent={{
                      id: 'intra-agent',
                      name: 'Intra',
                      model:
                        currentRun?.modelId ||
                        (settings?.mode === 'byok' ? settings.modelId : '离线引擎'),
                    }}
                    sources={researchProgressModel.sources}
                    sections={researchProgressModel.sections}
                    elapsed={elapsedSeconds}
                    status={isRunning ? 'running' : 'done'}
                  />
                ) : activeArtifact.researchJson ? (
                  <div className="matrix-card">
                    <table className="matrix-table">
                      <thead>
                        <tr>
                          <th style={{ width: 140 }}>对比维度</th>
                          {activeArtifact.researchJson.pages.map((p) => (
                            <th key={p.source}>{p.title}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {activeArtifact.researchJson.dimensions.map((dim) => (
                          <tr key={dim}>
                            <td style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>{dim}</td>
                            {activeArtifact.researchJson!.pages.map((p) => {
                              const f = p.findings.find((x) => x.dimension === dim);
                              return (
                                <td key={p.source}>
                                  <div>{f?.summary ?? '—'}</div>
                                  {f && f.evidence_refs.length > 0 && (
                                    <button
                                      type="button"
                                      className="evidence-trigger"
                                      onClick={() =>
                                        void handleInspectEvidence(f.evidence_refs, p.title)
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
                ) : (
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
                                  type="button"
                                  className="evidence-trigger"
                                  onClick={() =>
                                    void handleInspectEvidence(
                                      cand.evidence_refs,
                                      `公式：${cand.calculation}`,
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
                                <Badge tone="neutral">支持</Badge>
                              ) : cand.supports_guests === false ? (
                                <Badge tone="danger">不支持</Badge>
                              ) : (
                                <Badge tone="warning">未写明</Badge>
                              )}
                            </td>
                            <td>
                              <Badge
                                tone={
                                  cand.verdict === 'eligible'
                                    ? 'info'
                                    : cand.verdict === 'unknown'
                                      ? 'warning'
                                      : 'neutral'
                                }
                              >
                                {cand.reason}
                              </Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </main>

        {/* RIGHT SIDEBAR: PURE SINGLE CHAT DIALOG (on-demand) */}
        {chatOpen && (
          <aside className="chat-sidebar" aria-label="Intra 对话">
            <div className="chat-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span style={{ fontWeight: 600, fontSize: 13 }}>Intra</span>
                {taskEntries.length > 0 && (
                  <button
                    type="button"
                    className={`icon-btn ${historyOpen ? 'active' : ''}`}
                    style={{ width: 'auto', padding: '0 7px', gap: 4, fontSize: 11.5 }}
                    onClick={() => setHistoryOpen((v) => !v)}
                    title="历史对话"
                  >
                    <History size={12.5} />
                    <span>{taskEntries.length}</span>
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  className="chat-suggestion-pill"
                  style={{
                    padding: '3px 8px',
                    fontSize: 11.5,
                    fontWeight: 600,
                    width: 'auto',
                  }}
                  title="MCP 客户端配对与单次交付记录"
                  onClick={async () => {
                    const cp = await window.intra.accessControl.getState();
                    setAccessControl(cp);
                    setSettingsTab('dev');
                    setSettingsOpen(true);
                  }}
                >
                  <span>
                    MCP 管控
                    {accessControl.waitingRequests.length > 0
                      ? ` · 待审(${accessControl.waitingRequests.length})`
                      : ''}
                  </span>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="新对话"
                  aria-label="开启新对话"
                  onClick={() => {
                    setHistoryOpen(false);
                    setActiveTaskId(null);
                    setActiveRunId(null);
                    setActiveArtifact(null);
                    setRunEvents([]);
                  }}
                >
                  <Plus size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="API 密钥与设置"
                  aria-label="打开模型与密钥设置"
                  onClick={() => {
                    setSettingsTab('model');
                    setSettingsOpen(true);
                  }}
                >
                  <Settings size={14.5} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="收起对话栏"
                  aria-label="收起对话栏"
                  onClick={() => setChatOpen(false)}
                >
                  <X size={14.5} />
                </button>
              </div>
            </div>

            {historyOpen && taskEntries.length > 0 && (
              <div className="chat-history-drawer">
                {taskEntries.map((entry) => (
                  <div
                    key={entry.task.id}
                    className={`chat-history-row ${entry.task.id === activeTaskId ? 'active' : ''}`}
                  >
                    <button
                      type="button"
                      style={{
                        flex: 1,
                        minWidth: 0,
                        border: 'none',
                        background: 'none',
                        textAlign: 'left',
                        cursor: 'pointer',
                        fontSize: 12,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      onClick={() => {
                        setHistoryOpen(false);
                        void refreshTasks(entry.task.id);
                      }}
                    >
                      {entry.task.goal}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 22, height: 22 }}
                      aria-label={`删除 ${entry.task.goal}`}
                      onClick={async () => {
                        await window.intra.tasks.delete(entry.task.id);
                        await refreshTasks(entry.task.id === activeTaskId ? null : activeTaskId);
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="chat-thread">
              <ApprovalPreviewDrawer
                state={accessControl}
                tabs={tabs}
                activeTabId={activeWebTab?.id ?? null}
              />

              {externalApproval && (
                <PermissionRequest
                  agent={{
                    name:
                      externalApproval.request.agentLabel || externalApproval.request.agentId,
                    model: '@intra/sdk',
                  }}
                  action="只读访问当前网页并取回摘要"
                  target={`${externalPreviewItems.length} 个网页标签`}
                  toolIcon={<ShieldAlert size={14} />}
                  risk="risky"
                  reason={externalApproval.request.goal}
                  previewTitle="网页范围"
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
              )}

              {!currentTaskEntry ? (
                !externalApproval && (
                  <div className="chat-welcome">
                    <div style={{ fontSize: 15.5, fontWeight: 600, letterSpacing: '-0.01em' }}>
                      有什么想让我帮你查证？
                    </div>
                    <p className="muted" style={{ lineHeight: 1.55 }}>
                      直接提问即可。我会读取已关联网页并附上可回跳核对的原文引文。
                    </p>
                    <div className="chat-suggestion-list">
                      {STARTER_PROMPTS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          className="chat-suggestion-pill"
                          onClick={() => void handleChatSend(prompt)}
                        >
                          <span>{prompt}</span>
                          <ArrowUpRight size={13} style={{ flexShrink: 0, opacity: 0.5 }} />
                        </button>
                      ))}
                    </div>
                  </div>
                )
              ) : (
                <>
                  <div className="chat-user-row">
                    <div className="chat-user-bubble">
                      {currentRun
                        ? describeRunPrompt(
                            currentTaskEntry.task.goal,
                            currentRun,
                            currentRunIndex,
                            runPromptLabels[currentRun.id],
                          )
                        : currentTaskEntry.task.goal}
                    </div>
                  </div>

                  <div className="chat-assistant-turn" data-ui-message>
                    {isRunning && toolCalls.length === 0 && (
                      <ThinkingLoader
                        size="sm"
                        phases={['正在读取网页快照', '提炼事实与原文引文', '交叉核验结论']}
                      />
                    )}

                    {toolCalls.length > 0 && (
                      <ToolCallGroup
                        label={
                          currentRun?.usage.modelCalls === 0
                            ? '已复用本地事实完成重算（0 模型调用）'
                            : `已执行 ${toolCalls.length} 步网页读取与核验`
                        }
                        runningLabel="正在读取网页并提取引文…"
                      >
                        {toolCalls.map((call) => (
                          <ToolCallCard
                            key={call.id}
                            name={call.name}
                            summary={call.summary}
                            status={call.status}
                            startedAt={call.startedAt}
                            duration={call.duration}
                            args={call.args}
                            result={call.result}
                            error={call.error}
                          />
                        ))}
                      </ToolCallGroup>
                    )}

                    {citedDeliverable && (
                      <CitedAnswer
                        segments={citedDeliverable.segments}
                        sources={citedDeliverable.sources}
                        pagesRead={citedDeliverable.pagesRead}
                        onOpenSource={(src) => void jumpToSourceQuote(src.id, src.quote)}
                      />
                    )}

                    {activeArtifact && (
                      <>
                        <div className="chat-followup-row">
                          <button
                            type="button"
                            className="chat-followup-chip"
                            onClick={() => {
                              if (surface?.kind === 'task') {
                                const firstWeb = realWebTabs[0] ?? tabs[0];
                                if (firstWeb) void switchToWebTab(firstWeb.id);
                              } else {
                                void switchToTaskTab(currentTaskEntry.task.id);
                              }
                            }}
                          >
                            <FileText size={11.5} />
                            <span>
                              {surface?.kind === 'task'
                                ? '切回浏览原网页'
                                : '在左侧展开完整对比表'}
                            </span>
                          </button>

                          {currentTaskEntry.task.template === 'compare_plans.v1' &&
                            currentRun &&
                            currentRun.constraints.seats === 12 && (
                              <button
                                type="button"
                                className="chat-followup-chip"
                                onClick={() => void handleChatSend('改成 13 人试试')}
                              >
                                <span>改成 13 人试试</span>
                              </button>
                            )}

                          {currentTaskEntry.task.template === 'compare_plans.v1' &&
                            currentRun &&
                            currentRun.constraints.monthly_budget_cny <= 1200 && (
                              <button
                                type="button"
                                className="chat-followup-chip"
                                onClick={() => void handleChatSend('预算放宽到 1500 元')}
                              >
                                <span>预算放宽到 1500 元</span>
                              </button>
                            )}
                        </div>

                        <MessageActions
                          text={activeArtifact.markdown}
                          actions={['copy', 'regenerate']}
                          versions={currentTaskEntry.runs.length}
                          version={currentRunIndex}
                          onVersionChange={(idx) => {
                            const target = currentTaskEntry.runs[idx];
                            if (target) void refreshTasks(currentTaskEntry.task.id, target.id);
                          }}
                          regenerating={isRunning}
                          onRegenerate={() => {
                            if (!currentRun) return;
                            void window.intra.tasks
                              .rerun({
                                taskId: currentTaskEntry.task.id,
                                changes: currentRun.constraints,
                                reuseFacts: false,
                              })
                              .then(({ runId }) => refreshTasks(currentTaskEntry.task.id, runId));
                          }}
                        />
                      </>
                    )}
                  </div>
                </>
              )}
              <div ref={threadEndRef} />
            </div>

            <div className="chat-composer-wrap">
              <ChatComposer
                key={selectedPresetId}
                placeholder="输入问题，按 Enter 发送…"
                models={orderedChatModels}
                onModelChange={(m) => void handleQuickModelSelect(m.id)}
                onSend={(msg) => void handleChatSend(msg)}
                folders={[]}
                apps={[]}
                tray={true}
                foot={
                  <div className="composer-foot-strip">
                    {realWebTabs.length === 0 ? (
                      <>
                        <span>尚未打开网页</span>
                        <button
                          type="button"
                          className="foot-link-btn"
                          onClick={async () => {
                            await window.intra.tabs.openBenchmarkSample();
                            toast.success('已打开 3 张示例定价页');
                          }}
                        >
                          + 加载 3 张示例页
                        </button>
                      </>
                    ) : (
                      <div className="composer-foot-tabs">
                        <span style={{ flexShrink: 0 }}>网页：</span>
                        {realWebTabs.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            className={`context-chip ${t.selectedForTask ? 'selected' : ''}`}
                            onClick={() => void window.intra.tabs.toggleSelected(t.id)}
                            title={t.url}
                          >
                            {t.selectedForTask ? <Check size={10} /> : <Plus size={10} />}
                            <span
                              style={{
                                maxWidth: 96,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {t.title}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                }
              />
            </div>
          </aside>
        )}
      </div>

      {/* Lightweight API Key & SDK Settings Dialog */}
      {settingsOpen && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSettingsOpen(false);
          }}
        >
          <div className="modal-box" role="dialog" aria-modal="true" aria-label="模型与密钥设置">
            <div
              style={{
                padding: '12px 16px',
                borderBottom: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <SegmentedControl
                aria-label="设置分区"
                kind="tabs"
                size="sm"
                variant="tray"
                value={settingsTab}
                onChange={(v) => setSettingsTab(v as 'model' | 'dev')}
                options={[
                  { value: 'model', label: '大模型与 API Key' },
                  { value: 'dev', label: 'MCP 接入与安全审计' },
                ]}
              />
              <button
                type="button"
                className="icon-btn"
                onClick={() => setSettingsOpen(false)}
                aria-label="关闭设置"
              >
                <X size={14} />
              </button>
            </div>

            {settingsTab === 'model' ? (
              <form
                style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 13 }}
                onSubmit={(e) => void handleSaveSettings(e)}
              >
                <SegmentedControl
                  aria-label="推理引擎模式"
                  size="sm"
                  variant="tray"
                  fullWidth
                  value={settingsMode}
                  onChange={(v) => {
                    const nextMode = v as 'fixture' | 'byok';
                    setSettingsMode(nextMode);
                    if (nextMode === 'fixture') setSelectedPresetId('fixture');
                  }}
                  options={[
                    { value: 'fixture', label: '离线演示引擎（免密钥）' },
                    { value: 'byok', label: '接入大模型 API (BYOK)' },
                  ]}
                />

                {settingsMode === 'byok' && (
                  <>
                    <Select
                      label="服务商预设"
                      value={selectedPresetId === 'fixture' ? 'openai' : selectedPresetId}
                      options={MODEL_PRESETS.filter((p) => p.mode === 'byok').map((p) => ({
                        value: p.id,
                        label: p.name,
                        description: p.baseUrl,
                      }))}
                      onChange={(id) => {
                        setSelectedPresetId(id);
                        const found = MODEL_PRESETS.find((p) => p.id === id);
                        if (found) {
                          setSettingsBaseUrl(found.baseUrl);
                          if (found.modelId) setSettingsModelId(found.modelId);
                        }
                      }}
                    />
                    <TextField
                      label="API Base URL"
                      value={settingsBaseUrl}
                      onChange={(e) => setSettingsBaseUrl(e.target.value)}
                      placeholder="https://api.openai.com/v1"
                    />
                    <TextField
                      label="Model ID"
                      value={settingsModelId}
                      onChange={(e) => setSettingsModelId(e.target.value)}
                      placeholder="gpt-4o-mini / gemini-2.5-flash / deepseek-chat"
                    />
                    <TextField
                      label="API Key（通过 macOS 系统钥匙串加密保存）"
                      type="password"
                      value={settingsApiKey}
                      onChange={(e) => setSettingsApiKey(e.target.value)}
                      placeholder={
                        settings?.hasApiKey
                          ? '已保存密钥（留空保持不变）'
                          : '粘贴 API Key（本地 Ollama 可留空）…'
                      }
                    />
                  </>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                  <Button type="button" variant="secondary" onClick={() => setSettingsOpen(false)}>
                    取消
                  </Button>
                  <Button type="submit" variant="primary">
                    保存
                  </Button>
                </div>
              </form>
            ) : (
              <div
                style={{
                  padding: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  maxHeight: '72vh',
                  overflowY: 'auto',
                }}
              >
                <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
                  客户端首次连接需在 Intra 弹窗点击「确认配对」，仅支持白名单字段提取预览与「仅允许本次」单次快照交付（零正文落盘）。
                </div>
                <TextField
                  label="交互式配对 Claude Code（终端运行后在 Intra 点确认）"
                  value={settings?.pairClaudeCmd ?? accessControl.pairClaudeCmd}
                  readOnly
                  copyable
                />
                <TextField
                  label="交互式配对 Cursor（终端运行后在 Intra 点确认）"
                  value={settings?.pairCursorCmd ?? accessControl.pairCursorCmd}
                  readOnly
                  copyable
                />

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      await window.intra.tabs.openErrorConsoleSample();
                      setSettingsOpen(false);
                      toast.success('已打开模拟内部监控台（记录 E-1842 / E-1843）');
                    }}
                  >
                    1. 打开模拟内部报错后台
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={async () => {
                      setSettingsOpen(false);
                      await window.intra.accessControl.triggerSimulatedRead();
                      setChatOpen(true);
                    }}
                  >
                    2. 模拟 Claude Code 请求读取单条报错
                  </Button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>
                    已配对客户端 ({accessControl.pairedClients.length})
                  </span>
                  {accessControl.pairedClients.length === 0 ? (
                    <div className="muted" style={{ fontSize: 12 }}>
                      暂无已配对客户端。
                    </div>
                  ) : (
                    accessControl.pairedClients.map((c) => (
                      <div
                        key={c.clientId}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '6px 10px',
                          borderRadius: 8,
                          border: '1px solid var(--border)',
                          fontSize: 12,
                        }}
                      >
                        <span>
                          <strong>{c.label}</strong> ({c.tokenPreview})
                        </span>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={async () => {
                            await window.intra.accessControl.revokeClient(c.clientId);
                            toast.success(`已吊销客户端 ${c.label} 凭据并清空待交付请求`);
                          }}
                        >
                          吊销凭据
                        </Button>
                      </div>
                    ))
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>
                      本地交付审计元数据（零原始正文 · {accessControl.deliveryAudits.length}）
                    </span>
                    {accessControl.deliveryAudits.length > 0 && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={async () => {
                          await window.intra.accessControl.clearLocalRecords();
                          toast.success('已清空本地交付记录与证据引用');
                        }}
                      >
                        清空记录
                      </Button>
                    )}
                  </div>
                  <div
                    style={{
                      maxHeight: 140,
                      overflowY: 'auto',
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                      padding: '6px 10px',
                      fontSize: 11.5,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                    }}
                  >
                    {accessControl.deliveryAudits.length === 0 ? (
                      <span className="muted">暂无交付记录</span>
                    ) : (
                      accessControl.deliveryAudits.slice(0, 12).map((a) => (
                        <div
                          key={a.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                          }}
                        >
                          <span>
                            [{a.decision}] <strong>{a.clientLabel}</strong> ·{' '}
                            {a.fieldCategories.length > 0
                              ? a.fieldCategories.join('/')
                              : a.sourceAnchorRef}
                          </span>
                          {a.decision === 'delivered_once' && a.sourceAnchorRef.startsWith('E') && (
                            <button
                              type="button"
                              style={{
                                border: 'none',
                                background: 'none',
                                color: '#0284c7',
                                fontSize: 11,
                                cursor: 'pointer',
                                flexShrink: 0,
                              }}
                              onClick={async () => {
                                const loc = await window.intra.accessControl.locateEvidence(
                                  a.sourceAnchorRef,
                                );
                                setSettingsOpen(false);
                                toast(loc.message);
                              }}
                            >
                              回查 {a.sourceAnchorRef}
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {accessControl.funnelMetrics && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      纯数字内测计数：已交付{' '}
                      <strong>{accessControl.funnelMetrics.counters.deliveredOnceCount}</strong> 次 ·
                      拒绝/取消{' '}
                      <strong>
                        {accessControl.funnelMetrics.counters.rejectedCount +
                          accessControl.funnelMetrics.counters.cancelledCount}
                      </strong>{' '}
                      次 · 变更阻断{' '}
                      <strong>{accessControl.funnelMetrics.counters.staleBlockedCount}</strong> 次
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        const res = await window.intra.accessControl.exportDiagnostics();
                        if (res.saved) {
                          toast.success('已导出纯数字脱敏统计指标');
                        }
                      }}
                    >
                      导出计数 JSON
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <Toaster position="bottom-right" />
    </div>
  );
}
