import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Eye,
  Globe,
  Hand,
  Hash,
  MousePointerClick,
  Pencil,
  RotateCcw,
  Settings,
  Square,
  SquarePen,
  Trash2,
} from 'lucide-react';
import type { AgentChatMessage, AgentPlanStep, AgentSessionState } from '@intra/runtime';
import type { BrowserTabInfo } from '../../shared/ipc-types.ts';
import { resolveAgentBrand } from '@/components/ui/agent-brand-logos';
import {
  ThreadAskLine,
  ThreadDockSlot,
  ThreadErrorLine,
  ThreadJumpPill,
  ThreadTaskCard,
  ThreadToolGroup,
  type ThreadDockDecision,
  type ThreadTaskVisualState,
} from '@/components/ui/agent-thread-parts';
import { useI18n } from '@/i18n/index.tsx';

export interface AgentChatModelOption {
  id: string;
  name: string;
  description?: string;
  badge?: string;
}

export interface PendingReadRequestItem {
  requestId: string;
  clientLabel: string;
  pageTitle: string;
  reason: string;
}

export interface AgentChatComposerPanelProps {
  session: AgentSessionState;
  models: AgentChatModelOption[];
  selectedModelId: string;
  onSelectModel: (modelId: string) => void;
  activeTab: BrowserTabInfo | null;
  frozen: boolean;
  isModelConfigured?: boolean;
  onSend: (
    goal: string,
    options?: { readOnly?: boolean; targetTabId?: string },
  ) => Promise<void> | void;
  onSteer?: (hint: string) => Promise<void> | void;
  onTakeOver?: () => void;
  onStop: () => void;
  onResume: () => void;
  onClear: () => void;
  onFocusSource?: (tabId: string, quote?: string) => void;
  onOpenModelSettings?: () => void;
  onOpenCollabTab?: () => void;
  refOverlayActive?: boolean;
  refOverlaySummary?: string;
  onToggleRefOverlay?: () => void;
  pendingReadRequests?: PendingReadRequestItem[];
  onReviewReadRequest?: (requestId: string) => void;
  onRejectReadRequest?: (requestId: string) => void;
}

interface QueuedFollowUp {
  id: string;
  text: string;
  toolMode: 'operate' | 'observe';
  targetTabId?: string;
  targetTabTitle?: string;
  targetPartition?: string;
  targetDocumentVersion?: string;
  modelId: string;
  sessionId: string;
}

interface ArchivedThread {
  id: string;
  sessionId: string;
  title: string;
  modelId: string;
  messages: AgentChatMessage[];
  steps: AgentPlanStep[];
  savedAt: string;
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function isTypingElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if ((el as HTMLElement).isContentEditable) return true;
  return false;
}

function extractCitationSnippet(text: string): string | undefined {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length >= 10 &&
        l.length <= 120 &&
        !l.startsWith('已安全查看') &&
        !l.startsWith('可操作控件') &&
        !l.startsWith('你可以直接说'),
    );
  return lines[0];
}

function shouldShowCitation(msg: AgentChatMessage): boolean {
  if (msg.role !== 'assistant') return false;
  return /已安全查看|已读取|已结合|页面内容|可操作控件|observed|page/i.test(msg.text);
}

function MenuPopover({
  label,
  triggerSelector,
  items,
  value,
  onPick,
  onDelete,
  deleteLabel,
  footerAction,
  onClose,
  className,
}: {
  label: string;
  triggerSelector: string;
  items: { id: string; icon?: React.ReactNode; name: string; note: string; deletable?: boolean }[];
  value: string;
  onPick: (id: string) => void;
  onDelete?: (id: string) => void;
  deleteLabel?: string;
  footerAction?: { label: string; icon?: React.ReactNode; onClick: () => void };
  onClose: () => void;
  className: string;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (ref.current?.contains(target) || target?.closest?.(triggerSelector)) return;
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    ref.current?.querySelector<HTMLButtonElement>("[aria-checked='true']")?.focus();
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [onClose, triggerSelector]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const buttons = Array.from(
      ref.current?.querySelectorAll<HTMLButtonElement>("[role='menuitemradio']") ?? [],
    );
    const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (n: number) => buttons[(n + buttons.length) % buttons.length]?.focus();
    if (e.key === 'ArrowDown') focusAt(idx + 1);
    else if (e.key === 'ArrowUp') focusAt(idx - 1);
    else if (e.key === 'Home') focusAt(0);
    else if (e.key === 'End') focusAt(buttons.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') onClose();
    else return;
    if (e.key !== 'Tab') e.preventDefault();
  };

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={`uistack-chat-menu ${className}`}
    >
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <div key={item.id} className="uistack-chat-menu-row">
            <button
              type="button"
              role="menuitemradio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onPick(item.id)}
              className={`uistack-chat-menu-item ${selected ? 'is-selected' : ''}`}
            >
              {item.icon && <span className="uistack-chat-menu-icon">{item.icon}</span>}
              <span className="uistack-chat-menu-copy">
                <span className="uistack-chat-menu-name">{item.name}</span>
                <span className="uistack-chat-menu-note">{item.note}</span>
              </span>
              {selected && <Check size={14} strokeWidth={2} className="uistack-chat-menu-check" />}
            </button>
            {item.deletable && onDelete && (
              <button
                type="button"
                className="uistack-chat-menu-del"
                aria-label={deleteLabel || '删除'}
                title={deleteLabel || '删除'}
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(item.id);
                }}
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>
        );
      })}
      {footerAction && (
        <>
          <div className="uistack-chat-menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="uistack-chat-menu-item"
            onClick={footerAction.onClick}
          >
            {footerAction.icon && <span className="uistack-chat-menu-icon">{footerAction.icon}</span>}
            <span className="uistack-chat-menu-copy">
              <span className="uistack-chat-menu-name">{footerAction.label}</span>
            </span>
          </button>
        </>
      )}
    </div>
  );
}

const LINE_PX = 22;

/**
 * Intra AI Chat panel with Thread display mechanics:
 * - Auto-folding ThreadToolGroup (expands while running with live 0.1s timer, folds 650ms after completion)
 * - Docked decision card (ThreadDockSlot) above composer + quiet inline ThreadAskLine in stream
 * - Inline compact ThreadTaskCard jumping straight to AI 协作 tab
 * - Calm plain-text reading column, smart auto-follow, counted ThreadJumpPill, quiet error lines
 */
export const AgentChatComposerPanel: React.FC<AgentChatComposerPanelProps> = ({
  session,
  models,
  selectedModelId,
  onSelectModel,
  activeTab,
  frozen,
  isModelConfigured = false,
  onSend,
  onSteer,
  onTakeOver,
  onStop,
  onResume,
  onClear,
  onFocusSource,
  onOpenModelSettings,
  onOpenCollabTab,
  refOverlayActive = false,
  refOverlaySummary,
  onToggleRefOverlay,
  pendingReadRequests = [],
  onReviewReadRequest,
  onRejectReadRequest,
}) => {
  const { locale, t } = useI18n();
  const isEn = locale === 'en';
  const tr = useCallback((zh: string, en: string) => (isEn ? en : zh), [isEn]);

  const titleId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const menuOpenRef = useRef<'model' | 'chats' | null>(null);

  const [menu, setMenu] = useState<'model' | 'chats' | null>(null);
  const [draftByThread, setDraftByThread] = useState<Record<string, string>>({});
  const [toolMode, setToolMode] = useState<'operate' | 'observe'>('operate');
  const [queue, setQueue] = useState<QueuedFollowUp[]>([]);
  const [queuePausedReason, setQueuePausedReason] = useState<string | null>(null);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [editingQueueText, setEditingQueueText] = useState('');
  const [archived, setArchived] = useState<ArchivedThread[]>([]);
  const [viewingThreadId, setViewingThreadId] = useState<string>('live');
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');

  // Dock state
  const [dockFolded, setDockFolded] = useState(false);
  const [dockIndex, setDockIndex] = useState(0);
  const [dockFlash, setDockFlash] = useState(0);
  const seenDecisionIdsRef = useRef<Set<string>>(new Set());

  // Track last resolved pause for calm "已处理" inline AskLine state
  const [resolvedPause, setResolvedPause] = useState<{ sessionId: string; reason: string } | null>(
    null,
  );
  const prevPauseRef = useRef<{ active: boolean; reason: string; sessionId: string }>({
    active: false,
    reason: '',
    sessionId: session.sessionId,
  });

  // Smart auto-follow state
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const [scrollDist, setScrollDist] = useState(0);
  const [newLines, setNewLines] = useState(0);
  const baseHeightRef = useRef(0);
  const intentAtRef = useRef(0);

  const queueSeqRef = useRef(0);
  const prevStatusRef = useRef(session.status);

  const draft = draftByThread[viewingThreadId] ?? '';
  const setDraft = useCallback(
    (value: string) => {
      setDraftByThread((prev) => ({ ...prev, [viewingThreadId]: value }));
    },
    [viewingThreadId],
  );

  useEffect(() => {
    menuOpenRef.current = menu;
  }, [menu]);

  const activeModel = useMemo(
    () =>
      models.find((m) => m.id === selectedModelId) ??
      models[0] ?? { id: 'fixture', name: 'Intra AI', description: '' },
    [models, selectedModelId],
  );
  const activeBrand = useMemo(() => resolveAgentBrand(activeModel.name), [activeModel.name]);

  const isRunning = session.status === 'running';
  const isPausedHuman = session.takeoverActive || session.status === 'paused_human';
  const isViewingLive = viewingThreadId === 'live';

  const currentArchived = useMemo(
    () => (isViewingLive ? null : archived.find((t) => t.id === viewingThreadId) ?? null),
    [isViewingLive, archived, viewingThreadId],
  );

  const displayedMessages = currentArchived ? currentArchived.messages : session.messages;
  const displayedSteps = currentArchived ? currentArchived.steps : session.steps;

  // Live 100ms ticker ONLY while any step is running
  const hasRunningStep = displayedSteps.some((s) => s.status === 'running');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hasRunningStep) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(t);
  }, [hasRunningStep]);

  // Track resolved pause state within the same session
  useEffect(() => {
    const prev = prevPauseRef.current;
    const defaultReason = tr(
      '检测到敏感控件或登录墙，请你在左侧亲自完成。',
      'Sensitive control or login wall detected. Complete it on the left.',
    );
    const currentReason = session.pauseReason || defaultReason;

    if (prev.sessionId !== session.sessionId) {
      setResolvedPause(null);
    } else if (prev.active && !isPausedHuman && prev.reason) {
      setResolvedPause({ sessionId: session.sessionId, reason: prev.reason });
    } else if (isPausedHuman) {
      setResolvedPause(null);
    }

    prevPauseRef.current = {
      active: isPausedHuman,
      reason: currentReason,
      sessionId: session.sessionId,
    };
  }, [isPausedHuman, session.pauseReason, session.sessionId, tr]);

  const liveTitle = useMemo(() => {
    if (session.goal.trim()) return session.goal.trim();
    const firstUser = session.messages.find((m) => m.role === 'user');
    if (firstUser) return firstUser.text.slice(0, 28);
    return tr('新对话', 'New chat');
  }, [session.goal, session.messages, tr]);

  const currentTitle = currentArchived ? currentArchived.title : liveTitle;

  const starterSuggestions = useMemo(
    () => [
      { label: tr('打开示例报错页并排查', 'Debug sample error page'), prompt: '打开示例报错页并排查原因' },
      { label: tr('查看当前网页', 'Inspect current page'), prompt: '读取当前网页内容和可操作控件' },
      { label: tr('打开 GitHub Trending', 'Open GitHub Trending'), prompt: '打开 https://github.com/trending' },
    ],
    [tr],
  );

  const followupSuggestions = useMemo(
    () => [
      { label: tr('向下滚动浏览', 'Scroll down'), prompt: '向下滚动浏览' },
      { label: tr('查看最新页面控件', 'Refresh page controls'), prompt: '读取当前网页内容和可操作控件' },
    ],
    [tr],
  );

  // Smart auto-follow helpers
  const setFollow = useCallback((on: boolean) => {
    followRef.current = on;
    setFollowing(on);
    if (on) setNewLines(0);
    else baseHeightRef.current = viewportRef.current?.scrollHeight ?? 0;
  }, []);

  const measureScroll = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    setScrollDist(el.scrollHeight - el.scrollTop - el.clientHeight);
  }, []);

  const jumpToLatest = useCallback(
    (smooth = true) => {
      setFollow(true);
      const el = viewportRef.current;
      if (!el) return;
      if (smooth) {
        const reduced =
          typeof matchMedia !== 'undefined' &&
          matchMedia('(prefers-reduced-motion: reduce)').matches;
        el.scrollTo({ top: el.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
      } else {
        el.scrollTop = el.scrollHeight;
      }
      setScrollDist(0);
    },
    [setFollow],
  );

  const markScrollIntent = useCallback(() => {
    intentAtRef.current = Date.now();
  }, []);

  const handleScroll = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const d = el.scrollHeight - el.scrollTop - el.clientHeight;
    setScrollDist(d);
    if (d < 40) {
      if (!followRef.current) setFollow(true);
    } else if (followRef.current && Date.now() - intentAtRef.current < 700) {
      setFollow(false);
    }
  }, [setFollow]);

  useLayoutEffect(() => {
    const el = viewportRef.current;
    const stream = streamRef.current;
    if (!el || !stream) return;
    const ro = new ResizeObserver(() => {
      if (followRef.current) {
        el.scrollTop = el.scrollHeight;
      } else {
        setNewLines(Math.max(0, Math.round((el.scrollHeight - baseHeightRef.current) / LINE_PX)));
      }
      measureScroll();
    });
    ro.observe(stream);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureScroll]);

  useEffect(() => {
    if (followRef.current) {
      const el = viewportRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [displayedMessages.length, displayedSteps.length, session.status, viewingThreadId]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [draft, viewingThreadId]);

  const dispatchPrompt = useCallback(
    (rawText: string, mode: 'operate' | 'observe' = toolMode, targetTabId?: string) => {
      const cleaned = rawText.trim();
      if (!cleaned || frozen) return;
      setViewingThreadId('live');
      setFollow(true);
      void onSend(cleaned, { readOnly: mode === 'observe', targetTabId });
      setAnnouncement(tr(`${activeModel.name} 正在执行指令`, `${activeModel.name} is running`));
    },
    [toolMode, frozen, onSend, activeModel.name, setFollow, tr],
  );

  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = session.status;

    if (prev === 'running' && (session.status === 'stopped' || session.status === 'paused_human')) {
      if (queue.length > 0) {
        setQueuePausedReason(
          session.status === 'paused_human'
            ? tr('等待你确认后继续队列', 'Waiting for confirmation to resume queue')
            : tr('已停止，队列已暂停', 'Stopped — queue paused'),
        );
      }
      return;
    }

    if (
      prev === 'running' &&
      (session.status === 'completed' || session.status === 'idle') &&
      !queuePausedReason &&
      !editingQueueId &&
      queue.length > 0 &&
      !frozen
    ) {
      const next = queue[0];
      if (!next) return;
      if (next.sessionId !== session.sessionId || next.modelId !== selectedModelId) {
        setQueuePausedReason(
          tr(
            '会话或模型已切换，请确认后再继续队列',
            'Session or model changed — confirm before resuming queue',
          ),
        );
        return;
      }
      const currentTabId = activeTab && !activeTab.isNewTab ? activeTab.id : undefined;
      const currentPartition = activeTab?.partition;
      const currentDocVer = activeTab?.documentVersion;
      if (
        next.targetTabId !== currentTabId ||
        next.targetPartition !== currentPartition ||
        next.targetDocumentVersion !== currentDocVer
      ) {
        setQueuePausedReason(
          tr(
            '目标网页已切换或刷新，请切回原页或点「继续」在当前页执行',
            'Target page changed or reloaded — switch back or click Resume to run on current page',
          ),
        );
        return;
      }
      setQueue((prevQueue) => prevQueue.slice(1));
      dispatchPrompt(next.text, next.toolMode, next.targetTabId);
    }
  }, [
    session.status,
    session.sessionId,
    selectedModelId,
    activeTab,
    queue,
    queuePausedReason,
    editingQueueId,
    frozen,
    dispatchPrompt,
    tr,
  ]);

  const handleSteer = () => {
    const text = draft.trim();
    if (!text || frozen || !onSteer) return;
    setDraft('');
    void onSteer(text);
    setAnnouncement(tr('已发送实时纠偏', 'Sent live steering'));
  };

  const handleQueue = () => {
    const text = draft.trim();
    if (!text || frozen) return;
    queueSeqRef.current += 1;
    setQueue((prev) => [
      ...prev,
      {
        id: `q_${queueSeqRef.current}`,
        text,
        toolMode,
        targetTabId: activeTab && !activeTab.isNewTab ? activeTab.id : undefined,
        targetTabTitle: activeTab && !activeTab.isNewTab ? activeTab.title : undefined,
        targetPartition: activeTab?.partition,
        targetDocumentVersion: activeTab?.documentVersion,
        modelId: selectedModelId,
        sessionId: session.sessionId,
      },
    ]);
    setDraft('');
    setAnnouncement(tr('已加入追问队列', 'Queued follow-up'));
  };

  const handleSubmit = () => {
    const text = draft.trim();
    if (!text || frozen) return;

    if (isViewingLive && isRunning) {
      if (onSteer) {
        handleSteer();
      } else {
        handleQueue();
      }
      return;
    }

    setDraft('');
    dispatchPrompt(text, toolMode);
  };

  const handleStop = useCallback(() => {
    onStop();
    if (queue.length > 0) {
      setQueuePausedReason(tr('已停止，队列已暂停', 'Stopped — queue paused'));
    }
    setAnnouncement(tr('已停止当前操作', 'Stopped'));
  }, [onStop, queue.length, tr]);

  const handleResumeQueue = () => {
    setQueuePausedReason(null);
    if (!isRunning && !editingQueueId && queue.length > 0 && !frozen) {
      const [next, ...rest] = queue;
      setQueue(rest);
      if (next) {
        dispatchPrompt(next.text, next.toolMode);
      }
    }
  };

  const handleNewChat = () => {
    if (session.messages.length > 0 || session.steps.length > 0) {
      setArchived((prev) => {
        if (prev.some((item) => item.sessionId === session.sessionId)) return prev;
        const snap: ArchivedThread = {
          id: `arch_${Date.now()}`,
          sessionId: session.sessionId,
          title: liveTitle,
          modelId: selectedModelId,
          messages: session.messages,
          steps: session.steps,
          savedAt: new Date().toISOString(),
        };
        return [snap, ...prev].slice(0, 12);
      });
    }
    setQueue([]);
    setQueuePausedReason(null);
    setEditingQueueId(null);
    setResolvedPause(null);
    setDockFolded(false);
    setDraftByThread((prev) => {
      const next = { ...prev };
      delete next.live;
      return next;
    });
    setViewingThreadId('live');
    setFollow(true);
    onClear();
    setAnnouncement(tr('已开启新对话', 'Started a new chat'));
  };

  const handleDeleteArchived = (threadId: string) => {
    setArchived((prev) => prev.filter((item) => item.id !== threadId));
    setDraftByThread((prev) => {
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
    if (viewingThreadId === threadId) {
      setViewingThreadId('live');
    }
  };

  const closeMenu = useCallback(() => {
    const selector =
      menuOpenRef.current === 'chats' ? '[data-uistack-chats]' : '[data-uistack-model]';
    rootRef.current?.querySelector<HTMLButtonElement>(selector)?.focus();
    setMenu(null);
  }, []);

  const handleCopy = (msgId: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedMsgId(msgId);
    setTimeout(() => {
      setCopiedMsgId((curr) => (curr === msgId ? null : curr));
    }, 1500);
  };

  // Build docked decision items: human takeover first, then waiting read reviews (never blind-approve)
  const pausedStep = useMemo(
    () => displayedSteps.find((s) => s.status === 'paused_human') ?? null,
    [displayedSteps],
  );

  const dockDecisions = useMemo<ThreadDockDecision[]>(() => {
    if (!isViewingLive) return [];
    const items: ThreadDockDecision[] = [];

    if (isPausedHuman) {
      const pauseQuestion =
        session.pauseReason ||
        tr(
          '检测到敏感控件或登录墙，请你在左侧网页亲自完成。',
          'Sensitive control or login wall detected. Complete it on the left page.',
        );
      const facts: { label: string; value: string }[] = [];
      if (activeTab && !activeTab.isNewTab) {
        facts.push({ label: tr('当前页面', 'Page'), value: activeTab.title });
      }
      if (pausedStep) {
        facts.push({
          label: tr('暂停步骤', 'Step'),
          value: pausedStep.targetRef
            ? `${pausedStep.title} (${pausedStep.targetRef})`
            : pausedStep.title,
        });
      }

      items.push({
        id: `takeover:${session.sessionId}:${session.pauseReason ?? ''}`,
        badge: tr('需要你确认', 'Needs you'),
        taskLabel: session.actor || activeModel.name,
        question: pauseQuestion,
        facts: facts.length > 0 ? facts : undefined,
        options: [
          {
            id: session.demoResultPending ? 'confirm-demo' : 'resume',
            title: session.demoResultPending ? t('plan.confirmDemo') : tr('交还 AI 继续', 'Resume AI'),
            summary: session.demoResultPending
              ? tr('仅记录你的确认，不会执行网页操作', 'Record your confirmation without taking any page actions')
              : tr('交还网页控制权', 'Hand back browser control'),
            recommended: !session.demoResultPending,
            onSelect: () => {
              setQueuePausedReason(null);
              onResume();
            },
          },
          {
            id: 'stop',
            title: tr('停止当前任务', 'Stop task'),
            summary: tr('终止操作，保持当前网页不变', 'Stop now and leave the page as is'),
            onSelect: handleStop,
          },
        ],
        onCustomReply: (text) => {
          handleStop();
          dispatchPrompt(text);
        },
        customPlaceholder: tr('或输入新的指令替代继续…', 'Or type a new instruction…'),
      });
    }

    for (const req of pendingReadRequests) {
      items.push({
        id: `read:${req.requestId}`,
        badge: tr('读取待审查', 'Read review'),
        taskLabel: req.clientLabel,
        question: tr(
          `${req.clientLabel} 请求查看「${req.pageTitle}」的脱敏内容`,
          `${req.clientLabel} requested a redacted snapshot of "${req.pageTitle}"`,
        ),
        facts: [{ label: tr('目的', 'Purpose'), value: req.reason }],
        options: [
          {
            id: 'review',
            title: tr('审查脱敏预览', 'Review redacted preview'),
            summary: tr(
              '确认具体发送字段后再一次性放行',
              'Inspect exact redacted fields before approving once',
            ),
            recommended: true,
            onSelect: () => {
              if (onReviewReadRequest) {
                onReviewReadRequest(req.requestId);
              } else {
                onOpenCollabTab?.();
              }
            },
          },
          {
            id: 'reject',
            title: tr('拒绝此次读取', 'Reject request'),
            summary: tr('不向该工具发送任何页面数据', 'Do not send any page data'),
            onSelect: () => onRejectReadRequest?.(req.requestId),
          },
        ],
      });
    }

    return items;
  }, [
    isViewingLive,
    isPausedHuman,
    session.sessionId,
    session.pauseReason,
    session.demoResultPending,
    t,
    session.actor,
    activeModel.name,
    activeTab,
    pausedStep,
    pendingReadRequests,
    onResume,
    handleStop,
    dispatchPrompt,
    onReviewReadRequest,
    onOpenCollabTab,
    onRejectReadRequest,
    tr,
  ]);

  // Auto-unfold dock whenever a brand-new decision arrives
  useEffect(() => {
    let hasNew = false;
    for (const d of dockDecisions) {
      if (!seenDecisionIdsRef.current.has(d.id)) {
        seenDecisionIdsRef.current.add(d.id);
        hasNew = true;
      }
    }
    if (hasNew) {
      setDockFolded(false);
      setDockIndex(0);
    }
    if (dockIndex >= dockDecisions.length && dockDecisions.length > 0) {
      setDockIndex(0);
    }
  }, [dockDecisions, dockIndex]);

  const showDockDecision = useCallback(
    (decisionId?: string) => {
      if (dockDecisions.length === 0) return;
      if (decisionId) {
        const idx = dockDecisions.findIndex((d) => d.id === decisionId);
        if (idx >= 0) setDockIndex(idx);
      }
      setDockFolded(false);
      setDockFlash((n) => n + 1);
      window.requestAnimationFrame(() => {
        dockRef.current
          ?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')
          ?.focus({ preventScroll: true });
      });
    },
    [dockDecisions],
  );

  // Global thread keyboard shortcuts (only when Chat panel is visible & user is not typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const root = rootRef.current;
      if (!root || root.offsetParent === null) return;
      const active = document.activeElement;
      if (active && active !== document.body && !root.contains(active)) return;
      if (isTypingElement(active)) return;
      if ((active as HTMLElement | null)?.closest('.uistack-chat-menu')) return;

      if (e.key === '/') {
        e.preventDefault();
        textareaRef.current?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        jumpToLatest(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [jumpToLatest]);

  // Group displayedSteps onto their corresponding user turn (leadingSteps before first user message)
  const groupedSteps = useMemo(() => {
    const userIndices: { idx: number; ts: number }[] = [];
    displayedMessages.forEach((m, idx) => {
      if (m.role === 'user') {
        const ts = Date.parse(m.timestamp);
        userIndices.push({ idx, ts: Number.isNaN(ts) ? 0 : ts });
      }
    });

    const leadingSteps: AgentPlanStep[] = [];
    const byUserMsgIdx = new Map<number, AgentPlanStep[]>();

    for (const step of displayedSteps) {
      if (userIndices.length === 0) {
        leadingSteps.push(step);
        continue;
      }
      const stepTs = Date.parse(step.timestamp);
      const validStepTs = Number.isNaN(stepTs) ? 0 : stepTs;
      let targetIdx: number | null = null;
      for (const u of userIndices) {
        if (validStepTs >= u.ts) targetIdx = u.idx;
      }
      if (targetIdx === null) {
        leadingSteps.push(step);
      } else {
        const arr = byUserMsgIdx.get(targetIdx) ?? [];
        arr.push(step);
        byUserMsgIdx.set(targetIdx, arr);
      }
    }

    return { leadingSteps, byUserMsgIdx };
  }, [displayedMessages, displayedSteps]);

  // Determine the last user message index to place inline TaskCard & AskLine cleanly
  const lastUserPrompt = useMemo(() => {
    for (let i = displayedMessages.length - 1; i >= 0; i -= 1) {
      if (displayedMessages[i]?.role === 'user') return displayedMessages[i]!.text;
    }
    return null;
  }, [displayedMessages]);

  // TaskCard summary metrics
  const taskMetrics = useMemo(() => {
    const total = displayedSteps.filter((s) => s.status !== 'interrupted').length;
    const done = displayedSteps.filter((s) => s.status === 'done').length;
    if (isViewingLive && session.status === 'stopped') {
      return { total, done, state: 'stopped' as const, statusText: tr('已停止', 'Stopped') };
    }
    const hasFailed = displayedSteps.some((s) => s.status === 'failed' || s.status === 'blocked');
    const state: ThreadTaskVisualState =
      isViewingLive && isPausedHuman
        ? 'paused'
        : isViewingLive && isRunning
          ? 'running'
          : hasFailed
            ? 'failed'
            : 'done';
    const statusText =
      state === 'paused'
        ? tr('等待你接管', 'Waiting for you')
        : state === 'running'
          ? displayedSteps.find((s) => s.status === 'running')?.title ||
            tr('正在执行…', 'Running…')
          : state === 'failed'
            ? tr('部分步骤需注意 · 已隔离', 'Needs attention · isolated')
            : tr('已完成 · 安全隔离中', 'Done · isolated');
    return { total, done, state, statusText };
  }, [displayedSteps, isViewingLive, isPausedHuman, isRunning, session.status, tr]);

  const askedSet = useMemo(
    () => new Set(displayedMessages.filter((m) => m.role === 'user').map((m) => m.text)),
    [displayedMessages],
  );

  const visibleSuggestions = useMemo(() => {
    if (!isViewingLive || isRunning || isPausedHuman) return [];
    const source = displayedMessages.length === 0 ? starterSuggestions : followupSuggestions;
    return source.filter((s) => !askedSet.has(s.prompt));
  }, [
    isViewingLive,
    isRunning,
    isPausedHuman,
    displayedMessages.length,
    starterSuggestions,
    followupSuggestions,
    askedSet,
  ]);

  const threadMenuItems = useMemo(() => {
    const liveDraft = draftByThread.live?.trim();
    const liveNote = isRunning
      ? tr('执行中…', 'Running…')
      : queue.length > 0
        ? tr(`${queue.length} 条排队`, `${queue.length} queued`)
        : liveDraft
          ? tr(`草稿：${liveDraft.slice(0, 20)}`, `Draft: ${liveDraft.slice(0, 20)}`)
          : session.messages.length > 0
            ? session.messages[session.messages.length - 1]!.text.slice(0, 32)
            : tr('当前隔离网页会话', 'Current isolated page session');
    return [
      { id: 'live', name: liveTitle, note: liveNote, deletable: false },
      ...archived.map((item) => {
        const d = draftByThread[item.id]?.trim();
        return {
          id: item.id,
          name: item.title,
          note: d
            ? tr(`草稿：${d.slice(0, 20)}`, `Draft: ${d.slice(0, 20)}`)
            : tr(`历史 · ${formatShortTime(item.savedAt)}`, `Past · ${formatShortTime(item.savedAt)}`),
          deletable: true,
        };
      }),
    ];
  }, [isRunning, queue.length, draftByThread, session.messages, liveTitle, archived, tr]);

  const findPrecedingUserPrompt = (index: number): string | null => {
    for (let i = index - 1; i >= 0; i -= 1) {
      if (displayedMessages[i]?.role === 'user') return displayedMessages[i]!.text;
    }
    return null;
  };

  const citationTabId = activeTab && !activeTab.isNewTab ? activeTab.id : session.activeTabId;
  const citationTitle =
    activeTab && !activeTab.isNewTab ? activeTab.title : tr('当前网页', 'Current page');

  const activeAskQuestion =
    isViewingLive && isPausedHuman
      ? session.pauseReason ||
        tr(
          '检测到敏感控件或登录墙，请你在左侧亲自完成。',
          'Sensitive control or login wall detected. Complete it on the left.',
        )
      : isViewingLive && resolvedPause && resolvedPause.sessionId === session.sessionId
        ? resolvedPause.reason
        : null;

  const activeAskState: 'waiting' | 'answered' =
    isViewingLive && isPausedHuman ? 'waiting' : 'answered';

  const showJumpPill = !following && scrollDist > 100;
  const newLinesLabel =
    newLines > 0
      ? isEn
        ? `${newLines} new ${newLines === 1 ? 'line' : 'lines'}`
        : `${newLines} 行新内容`
      : undefined;

  const renderStepErrorLine = (steps: AgentPlanStep[], retryPrompt: string | null) => {
    const failed = steps.find((s) => s.status === 'blocked' || s.status === 'failed');
    if (!failed) return null;
    const text = failed.detail ? `${failed.title} · ${failed.detail}` : failed.title;
    return (
      <ThreadErrorLine
        text={text}
        retryLabel={tr('重试', 'Retry')}
        onRetry={
          isViewingLive && retryPrompt && !isRunning
            ? () => dispatchPrompt(retryPrompt)
            : undefined
        }
      />
    );
  };

  return (
    <section ref={rootRef} aria-labelledby={titleId} className="uistack-chat-root">
      <div className="uistack-chat-shell">
        {/* Frameless Header: Brand avatar + Conversation list popover + New chat */}
        <header className="uistack-chat-header">
          <span
            className="uistack-chat-avatar-badge"
            style={{ color: activeBrand.color }}
            aria-hidden="true"
          >
            {activeBrand.logo}
          </span>

          <div className="uistack-chat-header-meta">
            <h2 id={titleId} className="uistack-chat-title">
              <button
                type="button"
                data-uistack-chats
                aria-haspopup="menu"
                aria-expanded={menu === 'chats'}
                className="uistack-chat-title-btn"
                onClick={() => setMenu((m) => (m === 'chats' ? null : 'chats'))}
              >
                <span className="uistack-chat-title-text">{currentTitle}</span>
                <ChevronDown
                  size={14}
                  strokeWidth={1.75}
                  className={`uistack-chat-chevron ${menu === 'chats' ? 'is-open' : ''}`}
                />
              </button>
            </h2>
            <p className="uistack-chat-subtitle">
              {activeModel.name} · {activeTab && !activeTab.isNewTab ? activeTab.title : 'Intra'}
            </p>
          </div>

          <button
            type="button"
            className="icon-btn"
            aria-label={tr('新建对话', 'New chat')}
            title={tr('新建对话', 'New chat')}
            onClick={handleNewChat}
          >
            <SquarePen size={14} strokeWidth={1.7} />
          </button>

          {menu === 'chats' && (
            <MenuPopover
              label={tr('切换对话', 'Switch conversation')}
              triggerSelector="[data-uistack-chats]"
              items={threadMenuItems}
              value={viewingThreadId}
              onDelete={handleDeleteArchived}
              deleteLabel={tr('删除此对话', 'Delete conversation')}
              onClose={closeMenu}
              onPick={(id) => {
                setViewingThreadId(id);
                setFollow(true);
                closeMenu();
              }}
              className="is-below"
            />
          )}
        </header>

        {currentArchived && (
          <div className="uistack-archive-banner">
            <span>{tr('正在查看历史对话', 'Viewing archived conversation')}</span>
            <button
              type="button"
              className="uistack-archive-return"
              onClick={() => {
                setViewingThreadId('live');
                setFollow(true);
              }}
            >
              {tr('返回当前', 'Back to live')}
            </button>
          </div>
        )}

        {/* Scrollable Message Thread + Floating Counted Jump Pill */}
        <div className="uistack-chat-body">
          <div
            ref={viewportRef}
            onScroll={handleScroll}
            onWheel={markScrollIntent}
            onTouchMove={markScrollIntent}
            onPointerDown={markScrollIntent}
            onKeyDown={markScrollIntent}
            className="uistack-chat-viewport"
            aria-label={currentTitle}
          >
            <div ref={streamRef} className="uistack-chat-stream" role="log" aria-live="polite" aria-busy={isViewingLive && isRunning}>
              {displayedMessages.length === 0 && displayedSteps.length === 0 ? (
                <div className="uistack-chat-empty">
                  <div className="uistack-chat-empty-title">
                    {tr('想让 Intra 在左侧做什么？', 'What should Intra do on the left?')}
                  </div>
                  <p className="uistack-chat-empty-desc">
                    {tr(
                      '像普通大模型一样直接多轮对话；需要操作网页时，我会在左侧隔离浏览器中可视化点击、填写与滚动，涉及密码、提交、删除或支付时必暂停交由你确认。',
                      'Chat naturally across multiple turns. When a task needs the browser, I act visibly on the left page and always pause for passwords, submits, deletes, and payments.',
                    )}
                  </p>
                  {!isModelConfigured && isViewingLive && onOpenModelSettings && (
                    <div className="uistack-setup-card">
                      <span>
                        {tr(
                          '当前为离线演示模式（未连接大模型），仅支持基础网页指令。',
                          'Offline demo mode active (no LLM connected). Only basic page commands are available.',
                        )}
                      </span>
                      <button
                        type="button"
                        className="uistack-setup-btn"
                        onClick={onOpenModelSettings}
                      >
                        <Settings size={12} />
                        <span>{tr('配置 API Key / 连接 Ollama', 'Configure API Key / Ollama')}</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {/* Steps recorded before the first user prompt (e.g. external MCP agent run) */}
                  {groupedSteps.leadingSteps.length > 0 && (
                    <div className="intra-th-turn-tools">
                      <ThreadToolGroup steps={groupedSteps.leadingSteps} now={now} isEn={isEn} />
                      {renderStepErrorLine(groupedSteps.leadingSteps, lastUserPrompt)}
                    </div>
                  )}

                  {displayedMessages.map((msg, idx) => {
                    if (msg.role === 'user') {
                      const turnSteps = groupedSteps.byUserMsgIdx.get(idx) ?? [];
                      return (
                        <React.Fragment key={msg.id}>
                          <div className="uistack-msg-user-row">
                            <div className="uistack-msg-user-bubble" dir="auto">
                              {msg.text}
                            </div>
                          </div>
                          {turnSteps.length > 0 && (
                            <div className="intra-th-turn-tools">
                              <ThreadToolGroup steps={turnSteps} now={now} isEn={isEn} />
                              {renderStepErrorLine(turnSteps, msg.text)}
                            </div>
                          )}
                        </React.Fragment>
                      );
                    }
                    if (msg.role === 'system') {
                      return (
                        <div key={msg.id} className="uistack-msg-system">
                          {msg.text}
                        </div>
                      );
                    }

                    const isFirstAssistant = displayedMessages[idx - 1]?.role !== 'assistant';
                    const retryPrompt = findPrecedingUserPrompt(idx);
                    const isCopied = copiedMsgId === msg.id;
                    const showCite =
                      Boolean(onFocusSource) &&
                      Boolean(citationTabId) &&
                      shouldShowCitation(msg);
                    const citeQuote = showCite ? extractCitationSnippet(msg.text) : undefined;

                    return (
                      <div key={msg.id} className="uistack-msg-assistant">
                        {isFirstAssistant && (
                          <div className="uistack-msg-assistant-head">
                            <span
                              className="uistack-msg-brand"
                              style={{ color: activeBrand.color }}
                              aria-hidden="true"
                            >
                              {activeBrand.logo}
                            </span>
                            <span className="uistack-msg-name">{activeModel.name}</span>
                            <span className="uistack-msg-time">{formatShortTime(msg.timestamp)}</span>
                          </div>
                        )}
                        <div className="uistack-msg-assistant-body" dir="auto">
                          {msg.text}
                        </div>
                        {showCite && citationTabId && (
                          <div className="uistack-citations">
                            <button
                              type="button"
                              className="uistack-citation-chip"
                              title={tr('点击定位到左侧网页原文', 'Jump to source on left page')}
                              onClick={() => onFocusSource?.(citationTabId, citeQuote)}
                            >
                              <span className="uistack-citation-index">1</span>
                              <span className="uistack-citation-label">{citationTitle}</span>
                            </button>
                          </div>
                        )}
                        <div className="uistack-msg-actions">
                          <button
                            type="button"
                            className="uistack-msg-action-btn"
                            aria-label={tr('复制回答', 'Copy reply')}
                            onClick={() => handleCopy(msg.id, msg.text)}
                          >
                            {isCopied ? <Check size={12} /> : <Copy size={12} />}
                            <span>{isCopied ? tr('已复制', 'Copied') : tr('复制', 'Copy')}</span>
                          </button>
                          {isViewingLive && retryPrompt && !isRunning && (
                            <button
                              type="button"
                              className="uistack-msg-action-btn"
                              aria-label={tr('重试此问题', 'Retry prompt')}
                              onClick={() => dispatchPrompt(retryPrompt)}
                            >
                              <RotateCcw size={11.5} />
                              <span>{tr('重试', 'Retry')}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {/* Animated 3-dot Typing Indicator while live run is active */}
                  {isViewingLive && isRunning && (
                    <div className="uistack-typing-row" role="status" aria-live="polite">
                      <span
                        className="uistack-msg-brand"
                        style={{ color: activeBrand.color }}
                        aria-hidden="true"
                      >
                        {activeBrand.logo}
                      </span>
                      <span className="uistack-typing-bubble">
                        <span className="uistack-typing-dots" aria-hidden="true">
                          <i />
                          <i />
                          <i />
                        </span>
                        <span className="uistack-typing-label">
                          {tr('正在操作左侧网页…', 'Operating page…')}
                        </span>
                      </span>
                    </div>
                  )}

                  {/* Quiet inline AskLine pointing to the docked decision card */}
                  {activeAskQuestion && (
                    <ThreadAskLine
                      question={activeAskQuestion}
                      state={activeAskState}
                      askedLabel={tr('已请求确认', 'Asked')}
                      waitingLabel={tr('等待处理', 'waiting')}
                      answeredLabel={tr('已处理', 'answered')}
                      onClick={() => {
                        if (activeAskState === 'waiting') {
                          showDockDecision(`takeover:${session.sessionId}:${session.pauseReason ?? ''}`);
                        }
                      }}
                    />
                  )}

                  {/* Compact inline TaskCard linking to full AI 协作 rail */}
                  {displayedSteps.length > 0 && onOpenCollabTab && (
                    <ThreadTaskCard
                      title={currentTitle}
                      statusText={taskMetrics.statusText}
                      doneSteps={taskMetrics.done}
                      totalSteps={taskMetrics.total}
                      state={taskMetrics.state}
                      openLabel={tr('查看', 'Open')}
                      onOpen={onOpenCollabTab}
                    />
                  )}
                </>
              )}

              {visibleSuggestions.length > 0 && (
                <div className="uistack-suggestions">
                  {visibleSuggestions.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      className="uistack-suggestion-chip"
                      disabled={frozen}
                      onClick={() => dispatchPrompt(item.prompt)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {showJumpPill && (
            <ThreadJumpPill
              lines={newLines}
              live={isViewingLive && isRunning}
              jumpLabel={tr('跳到最新', 'Jump to latest')}
              newLinesLabel={newLinesLabel}
              onJump={() => jumpToLatest(true)}
            />
          )}
        </div>

        {/* Floating Docked Decision Card + Queue Tray + Composer Footer */}
        <div className="uistack-composer-dock">
          {menu === 'model' && (
            <MenuPopover
              label={tr('选择模型', 'Select model')}
              triggerSelector="[data-uistack-model]"
              items={models.map((m) => {
                const b = resolveAgentBrand(m.name);
                return {
                  id: m.id,
                  icon: (
                    <span className="uistack-menu-brand" style={{ color: b.color }}>
                      {b.logo}
                    </span>
                  ),
                  name: m.name,
                  note: m.description || m.badge || tr('本地运行时', 'Local runtime'),
                };
              })}
              value={selectedModelId}
              footerAction={
                onOpenModelSettings
                  ? {
                      label: tr('配置 API Key / 模型…', 'Configure API Key / Model…'),
                      icon: <Settings size={13} />,
                      onClick: () => {
                        setMenu(null);
                        onOpenModelSettings();
                      },
                    }
                  : undefined
              }
              onClose={closeMenu}
              onPick={(id) => {
                onSelectModel(id);
                const chosen = models.find((m) => m.id === id);
                if (chosen) {
                  setAnnouncement(
                    tr(`已切换模型为 ${chosen.name}`, `Switched model to ${chosen.name}`),
                  );
                }
                closeMenu();
              }}
              className="is-above"
            />
          )}

          {/* Docked Decision Card (takeover / login wall / read review) */}
          <ThreadDockSlot
            decisions={dockDecisions}
            activeIndex={dockIndex}
            folded={dockFolded}
            flash={dockFlash}
            isEn={isEn}
            dockRef={dockRef}
            onPage={(step) => {
              if (dockDecisions.length === 0) return;
              setDockIndex((prev) => (prev + step + dockDecisions.length) % dockDecisions.length);
            }}
            onLater={() => {
              setDockFolded(true);
              window.requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
            }}
            onShow={() => showDockDecision()}
          />

          {queue.length > 0 && (
            <div className="uistack-queue-tray" aria-label={tr('追问队列', 'Queued follow-ups')}>
              <div className="uistack-queue-head">
                <span>
                  {queuePausedReason
                    ? `${queuePausedReason} (${queue.length})`
                    : tr(`完成后自动发送（${queue.length} 条排队）`, `${queue.length} queued`)}
                </span>
                {queuePausedReason && !isRunning && (
                  <button
                    type="button"
                    className="uistack-queue-resume"
                    onClick={handleResumeQueue}
                  >
                    {tr('继续', 'Resume')}
                  </button>
                )}
              </div>
              {queue.map((item) => {
                const editing = editingQueueId === item.id;
                return (
                  <div key={item.id} className="uistack-queue-item">
                    {editing ? (
                      <input
                        autoFocus
                        className="uistack-queue-edit-input"
                        value={editingQueueText}
                        onChange={(e) => setEditingQueueText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            const nextText = editingQueueText.trim();
                            if (nextText) {
                              setQueue((prev) =>
                                prev.map((q) => (q.id === item.id ? { ...q, text: nextText } : q)),
                              );
                            }
                            setEditingQueueId(null);
                          } else if (e.key === 'Escape') {
                            setEditingQueueId(null);
                          }
                        }}
                        onBlur={() => {
                          const nextText = editingQueueText.trim();
                          if (nextText) {
                            setQueue((prev) =>
                              prev.map((q) => (q.id === item.id ? { ...q, text: nextText } : q)),
                            );
                          }
                          setEditingQueueId(null);
                        }}
                      />
                    ) : (
                      <span className="uistack-queue-text">{item.text}</span>
                    )}
                    <button
                      type="button"
                      className="uistack-queue-icon-btn"
                      aria-label={tr('编辑排队消息', 'Edit queued message')}
                      onClick={() => {
                        setEditingQueueId(item.id);
                        setEditingQueueText(item.text);
                      }}
                    >
                      <Pencil size={11} />
                    </button>
                    <button
                      type="button"
                      className="uistack-queue-icon-btn"
                      aria-label={tr('移除排队消息', 'Remove queued message')}
                      onClick={() => {
                        setQueue((prev) => {
                          const next = prev.filter((q) => q.id !== item.id);
                          if (next.length === 0) setQueuePausedReason(null);
                          return next;
                        });
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className={`uistack-composer-card ${frozen ? 'is-disabled' : ''}`}>
            <div className="uistack-composer-context">
              <span className="uistack-context-chip">
                <Globe size={11} />
                <span>
                  {activeTab && !activeTab.isNewTab
                    ? activeTab.title
                    : tr('未打开网页', 'No active page')}
                </span>
              </span>
              {onToggleRefOverlay && (
                <button
                  type="button"
                  className={`uistack-ref-chip ${refOverlayActive ? 'is-active' : ''}`}
                  disabled={!activeTab || activeTab.isNewTab}
                  onClick={onToggleRefOverlay}
                  title={
                    refOverlaySummary ||
                    tr(
                      '在左侧网页标注 @1/@2 可操作元素与红锁受保护控件',
                      'Show @1/@2 safe & locked element badges on the page',
                    )
                  }
                  aria-pressed={refOverlayActive}
                >
                  <Hash size={10.5} />
                  <span>@N</span>
                </button>
              )}
            </div>

            <textarea
              ref={textareaRef}
              rows={1}
              className="uistack-composer-textarea"
              value={draft}
              disabled={frozen}
              placeholder={
                frozen
                  ? tr('已暂停所有 AI 访问', 'AI access paused')
                  : isRunning
                    ? onSteer
                      ? tr('输入即时纠偏指令（Enter 立即转向）…', 'Steer live (Enter to redirect)…')
                      : tr('仅可排队追问，按 Esc 停止当前操作', 'Queue only. Press Esc to stop the current run.')
                    : tr(
                        `让 ${activeModel.name} 在左侧操作网页…（如：点击 @1）`,
                        `Ask ${activeModel.name} to act on the page… (e.g. click @1)`,
                      )
              }
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  if (isRunning) {
                    e.preventDefault();
                    handleStop();
                  } else if (dockDecisions.length > 0 && !dockFolded) {
                    e.preventDefault();
                    setDockFolded(true);
                  }
                  return;
                }
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
            />

            <div className="uistack-composer-bar">
              <div className="uistack-composer-tools">
                <button
                  type="button"
                  data-uistack-model
                  aria-haspopup="menu"
                  aria-expanded={menu === 'model'}
                  className="uistack-model-btn"
                  onClick={() => setMenu((m) => (m === 'model' ? null : 'model'))}
                >
                  <span className="uistack-model-btn-logo" style={{ color: activeBrand.color }}>
                    {activeBrand.logo}
                  </span>
                  <span className="uistack-model-btn-label">{activeModel.name}</span>
                  <ChevronDown
                    size={12}
                    className={`uistack-chat-chevron ${menu === 'model' ? 'is-open' : ''}`}
                  />
                </button>

                <button
                  type="button"
                  className={`uistack-tool-toggle ${toolMode === 'operate' ? 'is-active' : ''}`}
                  onClick={() => setToolMode((m) => (m === 'operate' ? 'observe' : 'operate'))}
                  title={
                    toolMode === 'operate'
                      ? tr('当前允许受控操作（敏感控件必暂停）', 'Controlled actions enabled')
                      : tr('当前仅只读观察页面', 'Read-only observation mode')
                  }
                >
                  {toolMode === 'operate' ? (
                    <>
                      <MousePointerClick size={12} />
                      <span>{tr('操控', 'Operate')}</span>
                    </>
                  ) : (
                    <>
                      <Eye size={12} />
                      <span>{tr('只读', 'Read-only')}</span>
                    </>
                  )}
                </button>
              </div>

              <div className="uistack-composer-actions">
                {isRunning && onTakeOver && draft.trim().length === 0 && (
                  <button
                    type="button"
                    className="uistack-takeover-btn"
                    aria-label={tr('暂停 AI，由你操作', 'Pause AI — you take control')}
                    title={tr('暂停 AI，由你操作', 'Pause AI — you take control')}
                    onClick={onTakeOver}
                  >
                    <Hand size={11.5} />
                    <span>{tr('接管', 'Take over')}</span>
                  </button>
                )}
                {isRunning && (
                  <button
                    type="button"
                    className="uistack-stop-btn"
                    aria-label={tr('停止执行', 'Stop')}
                    title={tr('停止执行 (Esc)', 'Stop (Esc)')}
                    onClick={handleStop}
                  >
                    <Square size={10} fill="currentColor" />
                  </button>
                )}

                {isRunning && draft.trim().length > 0 ? (
                  onSteer ? (
                    <>
                      <button
                        type="button"
                        className="uistack-queue-btn"
                        aria-label={tr('加入排队', 'Queue')}
                        title={tr('完成后再发送', 'Queue for after this run')}
                        disabled={frozen}
                        onClick={handleQueue}
                      >
                        {tr('排队', 'Queue')}
                      </button>
                      <button
                        type="button"
                        className="uistack-steer-btn"
                        aria-label={tr('即时纠偏', 'Steer now')}
                        title={tr('立即发给下一步 (Enter)', 'Redirect next turn (Enter)')}
                        disabled={frozen}
                        onClick={handleSteer}
                      >
                        {tr('纠偏', 'Steer')}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="uistack-send-btn"
                      aria-label={tr('加入排队', 'Queue')}
                      title={tr('加入追问队列', 'Add to queue')}
                      disabled={frozen}
                      onClick={handleQueue}
                    >
                      <ArrowUpIcon />
                    </button>
                  )
                ) : !isRunning ? (
                  <button
                    type="button"
                    className="uistack-send-btn"
                    aria-label={tr('发送指令', 'Send')}
                    title={tr('发送 (Enter)', 'Send (Enter)')}
                    disabled={!draft.trim() || frozen}
                    onClick={handleSubmit}
                  >
                    <ArrowUpIcon />
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          {isViewingLive && session.budget && session.budget.modelCalls > 0 && (
            <div className="uistack-budget-line" aria-live="polite">
              <span>
                {tr(
                  `本轮调用 ${session.budget.modelCalls}/${session.budget.maxModelCalls}`,
                  `Calls ${session.budget.modelCalls}/${session.budget.maxModelCalls}`,
                )}
              </span>
              {session.budget.deltaSavedChars > 0 && (
                <span>
                  {tr(
                    ` · 增量省 ${
                      session.budget.deltaSavedChars >= 1000
                        ? `${(session.budget.deltaSavedChars / 1000).toFixed(1)}k`
                        : session.budget.deltaSavedChars
                    } 字符`,
                    ` · Saved ${
                      session.budget.deltaSavedChars >= 1000
                        ? `${(session.budget.deltaSavedChars / 1000).toFixed(1)}k`
                        : session.budget.deltaSavedChars
                    } chars`,
                  )}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </section>
  );
};

const ArrowUpIcon = () => (
  <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m5 12 7-7 7 7" />
    <path d="M12 19V5" />
  </svg>
);
