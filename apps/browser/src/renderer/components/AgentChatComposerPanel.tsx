import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  Check,
  FileText,
  History,
  ListFilter,
  ScanLine,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Globe,
  Hand,
  Hash,
  Mic,
  Pencil,
  Plus,
  RotateCcw,
  Scissors,
  Settings,
  ShieldCheck,
  Slash,
  Sparkles,
  Square,
  SquarePen,
  Bug,
  BookOpen,
  MessageSquare,
  Table2,
  X,
} from 'lucide-react';
import type { AgentChatMessage, AgentPlanStep, AgentSessionState } from '@intra/runtime';
import type { BrowserTabInfo } from '../../shared/ipc-types.ts';
import { ChatPicker, ChatDeleteButton, type ChatChoice } from '@/components/ui/chat-picker';
import { resolveAgentBrand } from '@/components/ui/agent-brand-logos';
import { ChatMarkdown, ThinkingBlock } from '@/components/ui/chat-markdown';
import {
  ThreadCitationRow,
  ThreadDockSlot,
  ThreadJumpPill,
  ThreadQueuedFollowUps,
  ThreadToolGroup,
  type ThreadCitationSource,
  type ThreadDockDecision,
} from '@/components/ui/agent-thread-parts';
import { CHAT_ASSISTANT_PRESETS, CHAT_SLASH_COMMANDS } from '@/lib/chat-assistants';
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
  toolbar: HTMLDivElement | null;
  session: AgentSessionState;
  models: AgentChatModelOption[];
  selectedModelId: string;
  onSelectModel: (modelId: string) => void;
  activeTab: BrowserTabInfo | null;
  tabs?: BrowserTabInfo[];
  frozen: boolean;
  isModelConfigured?: boolean;
  onSend: (
    goal: string,
    options?: {
      readOnly?: boolean;
      targetTabId?: string;
      systemPromptAddon?: string;
      temperature?: number;
    },
  ) => Promise<void> | void;
  onSteer?: (hint: string) => Promise<void> | void;
  onTakeOver?: () => void;
  onStop: () => void;
  onResume: () => void;
  onClear: () => void;
  customSystemPrompt?: string;
  temperature?: number;
  onInsertContextDivider?: () => void;
  onDeleteMessage?: (messageId: string) => void;
  onSelectMessageVersion?: (messageId: string, versionIndex: number) => void;
  onEditAndResend?: (
    messageId: string,
    newText: string,
    options?: { readOnly?: boolean; systemPromptAddon?: string; temperature?: number },
  ) => Promise<void> | void;
  onRegenerateMessage?: (
    messageId: string,
    options?: { readOnly?: boolean; systemPromptAddon?: string; temperature?: number },
  ) => Promise<void> | void;
  onExportMarkdown?: (markdown: string, title: string) => void;
  onOpenUrl?: (url: string) => void;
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
  readOnly?: boolean;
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

function domainOfUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return '';
  }
}

function formatVoiceTimer(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = Math.floor(s / 60);
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

interface MinimalSpeechRecognitionEvent {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    [index: number]: { transcript: string };
  }>;
}

interface MinimalSpeechRecognitionErrorEvent {
  error: string;
}

interface MinimalSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: MinimalSpeechRecognitionEvent) => void) | null;
  onerror: ((ev: MinimalSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => MinimalSpeechRecognition;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

type ChatMenu = 'model' | 'chats' | 'assistant' | 'plus' | 'tabs' | 'commands';

const assistantIcons = { general: Sparkles, triage: Bug, docs: BookOpen, research: Table2 };

const LINE_PX = 22;

export const AgentChatComposerPanel: React.FC<AgentChatComposerPanelProps> = ({
  toolbar,
  session,
  models,
  selectedModelId,
  onSelectModel,
  activeTab,
  tabs = [],
  frozen,
  isModelConfigured = false,
  onSend,
  onSteer,
  onTakeOver,
  onStop,
  onResume,
  onClear,
  customSystemPrompt,
  temperature,
  onInsertContextDivider,
  onDeleteMessage,
  onSelectMessageVersion,
  onEditAndResend,
  onRegenerateMessage,
  onExportMarkdown,
  onOpenUrl,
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

  const historyRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const menuOpenRef = useRef<ChatMenu | null>(null);
  const [menu, setMenu] = useState<ChatMenu | null>(null);
  const slashRef = useRef<HTMLDivElement>(null);
  const slashId = React.useId();
  const [assistantId, setAssistantId] = useState<string>('general');
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingMsgText, setEditingMsgText] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const [dismissedStoppedId, setDismissedStoppedId] = useState<string | null>(null);
  const [draftByThread, setDraftByThread] = useState<Record<string, string>>({});
  const [attachedTabIdByThread, setAttachedTabIdByThread] = useState<Record<string, string | null>>({});
  const [sentAttachmentByPrompt, setSentAttachmentByPrompt] = useState<
    Record<string, { tabId: string; title: string }>
  >({});
  const [voiceState, setVoiceState] = useState<{
    status: 'recording' | 'error';
    elapsed: number;
    error?: string;
  } | null>(null);
  const recognitionRef = useRef<MinimalSpeechRecognition | null>(null);
  const voiceTimerRef = useRef<number | null>(null);
  const speechSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);
  const [queue, setQueue] = useState<QueuedFollowUp[]>([]);
  const [queuePausedReason, setQueuePausedReason] = useState<string | null>(null);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [archived, setArchived] = useState<ArchivedThread[]>([]);
  const [viewingThreadId, setViewingThreadId] = useState<string>('live');
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');

  // Dock state
  const [dockFolded, setDockFolded] = useState(false);
  const [dockIndex, setDockIndex] = useState(0);
  const [dockFlash, setDockFlash] = useState(0);
  const seenDecisionIdsRef = useRef<Set<string>>(new Set());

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

  const realTabs = useMemo(() => tabs.filter((tab) => !tab.isNewTab), [tabs]);
  const currentAttachedTabId = attachedTabIdByThread[viewingThreadId] ?? null;
  const attachedTab = useMemo(
    () => (currentAttachedTabId ? realTabs.find((tab) => tab.id === currentAttachedTabId) ?? null : null),
    [currentAttachedTabId, realTabs],
  );
  const setAttachedTabForThread = useCallback(
    (tabId: string | null) => {
      setAttachedTabIdByThread((prev) => ({ ...prev, [viewingThreadId]: tabId }));
    },
    [viewingThreadId],
  );

  const stopVoiceCapture = useCallback((resetState = true) => {
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // ignore abort errors from already stopped recognizer
      }
    }
    if (resetState) setVoiceState(null);
  }, []);

  useEffect(() => {
    return () => stopVoiceCapture(false);
  }, [stopVoiceCapture]);

  useEffect(() => {
    stopVoiceCapture(true);
  }, [viewingThreadId, stopVoiceCapture]);

  const startVoiceCapture = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    stopVoiceCapture(false);
    const rec = new Ctor();
    rec.lang = isEn ? 'en-US' : 'zh-CN';
    rec.continuous = true;
    rec.interimResults = false;
    recognitionRef.current = rec;
    setVoiceState({ status: 'recording', elapsed: 0 });
    voiceTimerRef.current = window.setInterval(() => {
      setVoiceState((prev) =>
        prev && prev.status === 'recording'
          ? { ...prev, elapsed: prev.elapsed + 1 }
          : prev,
      );
    }, 1000);

    rec.onresult = (ev) => {
      let appended = '';
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const res = ev.results[i];
        if (res?.isFinal && res[0]?.transcript) {
          appended += res[0].transcript;
        }
      }
      const clean = appended.trim();
      if (clean) {
        setDraftByThread((prev) => {
          const curr = prev[viewingThreadId] ?? '';
          const next = curr.trim() ? `${curr.replace(/\s*$/, ' ')}${clean}` : clean;
          return { ...prev, [viewingThreadId]: next };
        });
      }
    };

    rec.onerror = (ev) => {
      const code = ev.error;
      const msg =
        code === 'not-allowed' || code === 'service-not-allowed'
          ? tr('未获麦克风权限，请改为键盘输入。', 'Microphone permission denied. Type instead.')
          : code === 'no-speech'
            ? tr('没有检测到语音，请重试或改为输入。', 'No speech detected. Try again or type instead.')
            : tr('语音识别不可用，请改为输入。', 'Voice input unavailable. Type instead.');
      stopVoiceCapture(false);
      setVoiceState({ status: 'error', elapsed: 0, error: msg });
    };

    rec.onend = () => {
      if (voiceTimerRef.current !== null) {
        window.clearInterval(voiceTimerRef.current);
        voiceTimerRef.current = null;
      }
      recognitionRef.current = null;
      setVoiceState((prev) => (prev?.status === 'recording' ? null : prev));
    };

    try {
      rec.start();
    } catch {
      stopVoiceCapture(false);
      setVoiceState({
        status: 'error',
        elapsed: 0,
        error: tr('无法启动语音识别，请改为输入。', 'Could not start voice input. Type instead.'),
      });
    }
  }, [isEn, stopVoiceCapture, tr, viewingThreadId]);

  const finishVoiceCapture = useCallback(() => {
    const rec = recognitionRef.current;
    if (!rec) {
      setVoiceState(null);
      return;
    }
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    try {
      rec.stop();
    } catch {
      stopVoiceCapture(true);
    }
  }, [stopVoiceCapture]);

  useEffect(() => {
    menuOpenRef.current = menu;
  }, [menu]);

  const activeModel = useMemo(
    () =>
      models.find((m) => m.id === selectedModelId) ??
      models[0] ?? { id: 'fixture', name: 'Intra AI', description: '' },
    [models, selectedModelId],
  );
  const activeAssistant = useMemo(
    () => CHAT_ASSISTANT_PRESETS.find((p) => p.id === assistantId) ?? CHAT_ASSISTANT_PRESETS[0]!,
    [assistantId],
  );
  const combinedSystemPromptAddon = useMemo(() => {
    const parts = [activeAssistant.systemPrompt.trim(), (customSystemPrompt ?? '').trim()].filter(
      Boolean,
    );
    return parts.length > 0 ? parts.join('\n\n') : undefined;
  }, [activeAssistant.systemPrompt, customSystemPrompt]);
  const slashMatches = useMemo(() => {
    if (!draft.startsWith('/') || /\s/.test(draft)) return [];
    const q = draft.toLowerCase();
    return CHAT_SLASH_COMMANDS.filter((c) => c.cmd.toLowerCase().startsWith(q));
  }, [draft]);

  const isRunning = session.status === 'running';
  const isPausedHuman = session.takeoverActive || session.status === 'paused_human';
  const isViewingLive = viewingThreadId === 'live';
  const slashOpen = menu === null && isViewingLive && !isRunning && !frozen && slashMatches.length > 0;

  useEffect(() => {
    if (slashOpen) slashRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [slashOpen, slashIndex, slashMatches]);

  const currentArchived = useMemo(
    () => (isViewingLive ? null : archived.find((t) => t.id === viewingThreadId) ?? null),
    [isViewingLive, archived, viewingThreadId],
  );

  const displayedMessages = currentArchived ? currentArchived.messages : session.messages;
  const displayedSteps = currentArchived ? currentArchived.steps : session.steps;

  // Keep the elapsed timer moving between browser actions.
  const hasRunningStep = displayedSteps.some((s) => s.status === 'running');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hasRunningStep && !isRunning) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), hasRunningStep ? 100 : 1000);
    return () => window.clearInterval(t);
  }, [hasRunningStep, isRunning]);

  const liveTitle = useMemo(() => {
    if (session.goal.trim()) return session.goal.trim();
    const firstUser = session.messages.find((m) => m.role === 'user');
    if (firstUser) return firstUser.text.slice(0, 28);
    if (session.steps.length > 0) {
      const uniqueActors = new Set(
        session.steps.map((s) => (s.actor ?? session.actor).trim() || 'Intra AI'),
      );
      if (uniqueActors.size > 1) {
        return tr(
          `多 Agent 协作任务 (${uniqueActors.size})`,
          `Multi-Agent Task (${uniqueActors.size})`,
        );
      }
      return tr(
        `${session.actor || 'Intra AI'} 协作任务`,
        `${session.actor || 'Intra AI'} Task`,
      );
    }
    return tr('新对话', 'New chat');
  }, [session.goal, session.messages, session.steps, session.actor, tr]);

  const currentTitle = currentArchived ? currentArchived.title : liveTitle;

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
    (rawText: string, readOnly = false, targetTabId?: string) => {
      const cleaned = rawText.trim();
      if (!cleaned || frozen) return;
      const effectiveTabId = targetTabId ?? attachedTab?.id;
      const effectiveTabObj = effectiveTabId
        ? realTabs.find((tab) => tab.id === effectiveTabId) ?? null
        : null;
      if (effectiveTabObj) {
        setSentAttachmentByPrompt((prev) => ({
          ...prev,
          [`${session.sessionId}:${cleaned}`]: {
            tabId: effectiveTabObj.id,
            title: effectiveTabObj.title,
          },
        }));
      }
      setViewingThreadId('live');
      setFollow(true);
      void onSend(cleaned, {
        readOnly,
        targetTabId: effectiveTabId,
        systemPromptAddon: combinedSystemPromptAddon,
        temperature,
      });
      setAnnouncement(tr(`${activeModel.name} 正在执行指令`, `${activeModel.name} is running`));
    },
    [
      frozen,
      attachedTab,
      realTabs,
      session.sessionId,
      onSend,
      activeModel.name,
      setFollow,
      tr,
      combinedSystemPromptAddon,
      temperature,
    ],
  );

  const handleExportMarkdown = useCallback(() => {
    if (!onExportMarkdown) return;
    const lines: string[] = [`# ${currentTitle}`, ''];
    for (const msg of displayedMessages) {
      if (msg.kind === 'context_divider') {
        lines.push('---', '', `_${msg.text}_`, '');
        continue;
      }
      const roleLabel =
        msg.role === 'user' ? tr('用户', 'User') : msg.role === 'assistant' ? activeModel.name : 'System';
      lines.push(`## ${roleLabel}`, '');
      if (msg.reasoning) {
        lines.push('<details><summary>Thinking</summary>', '', msg.reasoning, '', '</details>', '');
      }
      lines.push(msg.text, '');
    }
    onExportMarkdown(lines.join('\n'), currentTitle);
    setAnnouncement(tr('已导出 Markdown', 'Exported Markdown'));
  }, [onExportMarkdown, currentTitle, displayedMessages, activeModel.name, tr]);

  const executeSlashCommand = useCallback(
    (cmd: (typeof CHAT_SLASH_COMMANDS)[number], fromMenu = false) => {
      if (!fromMenu) setDraft('');
      setSlashIndex(0);
      if (cmd.kind === 'action') {
        if (cmd.cmd === '/clear') {
          onInsertContextDivider?.();
          setAnnouncement(tr('已清除上下文', 'Context cleared'));
        } else if (cmd.cmd === '/export') {
          handleExportMarkdown();
        }
        return;
      }
      const prompt = isEn ? cmd.promptEn ?? cmd.promptZh ?? '' : cmd.promptZh ?? cmd.promptEn ?? '';
      if (prompt) {
        dispatchPrompt(prompt, Boolean(cmd.readOnly));
      }
    },
    [setDraft, onInsertContextDivider, handleExportMarkdown, isEn, dispatchPrompt, tr],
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
      dispatchPrompt(next.text, Boolean(next.readOnly), next.targetTabId);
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
    const queuedTab = attachedTab ?? (activeTab && !activeTab.isNewTab ? activeTab : null);
    setQueue((prev) => [
      ...prev,
      {
        id: `q_${queueSeqRef.current}`,
        text,
        readOnly: false,
        targetTabId: queuedTab?.id,
        targetTabTitle: queuedTab?.title,
        targetPartition: queuedTab?.partition,
        targetDocumentVersion: queuedTab?.documentVersion,
        modelId: selectedModelId,
        sessionId: session.sessionId,
      },
    ]);
    setDraft('');
    setAnnouncement(tr('已加入追问队列', 'Queued follow-up'));
  };

  const handleMoveQueueItem = useCallback((id: string, direction: -1 | 1) => {
    setQueue((prev) => {
      const idx = prev.findIndex((q) => q.id === id);
      const nextIdx = idx + direction;
      if (idx < 0 || nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      if (!item) return prev;
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  }, []);

  const handleSubmit = () => {
    const text = draft.trim();
    if (!text || frozen) return;
    const command = slashOpen && slashMatches[slashIndex];
    if (command) {
      executeSlashCommand(command);
      return;
    }

    if (isViewingLive && isRunning) {
      if (onSteer) {
        handleSteer();
      } else {
        handleQueue();
      }
      return;
    }

    setDraft('');
    dispatchPrompt(text);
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
        dispatchPrompt(next.text, Boolean(next.readOnly));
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
    setDockFolded(false);
    setDraftByThread((prev) => {
      const next = { ...prev };
      delete next.live;
      return next;
    });
    setAttachedTabIdByThread((prev) => {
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
    setAttachedTabIdByThread((prev) => {
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
    if (viewingThreadId === threadId) {
      setViewingThreadId('live');
    }
  };

  const closeMenu = useCallback(() => {
    if (menuOpenRef.current === 'chats') {
      historyRef.current?.focus();
    } else {
      const selector = menuOpenRef.current === 'model' ? '[data-uistack-model]' : '[data-uistack-plus]';
      rootRef.current?.querySelector<HTMLButtonElement>(selector)?.focus();
    }
    setMenu(null);
  }, []);

  const handleCopy = async (msgId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setAnnouncement(tr('未能复制，请手动选择文本', 'Copy failed. Select the text to copy it manually.'));
      return;
    }
    setAnnouncement(tr('已复制', 'Copied'));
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
          '检测到敏感控件或登录墙，请你在中间网页亲自完成。',
          'Sensitive control or login wall detected. Complete it on the page.',
        );
      const facts: { label: string; value: string }[] = [];
      if (activeTab && !activeTab.isNewTab) {
        facts.push({ label: tr('当前页面', 'Page'), value: activeTab.title });
      }
      if (pausedStep) {
        facts.push({
          label: tr('暂停步骤', 'Step'),
          value:
            pausedStep.targetRef && !pausedStep.title.includes(pausedStep.targetRef)
              ? `${pausedStep.title} (${pausedStep.targetRef})`
              : pausedStep.title,
        });
      }

      items.push({
        id: `takeover:${session.sessionId}:${session.pauseReason ?? ''}`,
        badge: session.demoResultPending ? tr('等待确认', 'Confirm') : tr('需要你接管', 'Take over'),
        icon: <Hand size={14} />,
        taskLabel: session.actor || activeModel.name,
        question: pauseQuestion,
        facts: facts.length > 0 ? facts : undefined,
        options: [
          {
            id: session.demoResultPending ? 'confirm-demo' : 'resume',
            title: session.demoResultPending ? t('plan.confirmDemo') : tr('交还控制权', 'Resume AI'),
            summary: session.demoResultPending
              ? tr('仅记录你的确认，不会执行网页操作', 'Record your confirmation without taking any page actions')
              : tr('完成手动操作后，让 AI 继续任务', 'Continue after completing the manual step'),
            onSelect: () => {
              setQueuePausedReason(null);
              onResume();
            },
          },
          {
            id: 'stop',
            title: tr('停止任务', 'Stop task'),
            summary: tr('终止操作，保持当前网页不变', 'Stop now and leave the page as is'),
            onSelect: handleStop,
          },
        ],
        onCustomReply: (text) => {
          handleStop();
          dispatchPrompt(text);
        },
        customPlaceholder: tr('或改用新指令…', 'Or give a new instruction…'),
      });
    }

    for (const req of pendingReadRequests) {
      items.push({
        id: `read:${req.requestId}`,
        badge: tr('读取请求', 'Read request'),
        icon: <ShieldCheck size={14} />,
        taskLabel: req.clientLabel,
        question: tr(
          `${req.clientLabel} 请求查看「${req.pageTitle}」的脱敏内容`,
          `${req.clientLabel} requested a redacted snapshot of "${req.pageTitle}"`,
        ),
        facts: [{ label: tr('目的', 'Purpose'), value: req.reason }],
        options: [
          {
            id: 'review',
            title: tr('查看脱敏预览', 'Review redactions'),
            summary: tr(
              '确认具体发送字段后再一次性放行',
              'Inspect exact redacted fields before approving once',
            ),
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
            title: tr('拒绝', 'Deny'),
            summary: tr('不向该工具发送任何页面数据', 'Do not send any page data'),
            onSelect: () => {
              onRejectReadRequest?.(req.requestId);
            },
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
    () => {
      if (dockDecisions.length === 0) return;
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
      if (!root || root.offsetParent === null || root.closest('[inert]')) return;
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
      // External operations belong to Action, never to a Chat turn or its citations.
      if (step.principalId) continue;
      if (step.action === 'reply' && step.status === 'done') continue;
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

  // Stopped tasks can be retried from the composer.
  const lastUserPrompt = useMemo(() => {
    for (let i = displayedMessages.length - 1; i >= 0; i -= 1) {
      if (displayedMessages[i]?.role === 'user') return displayedMessages[i]!.text;
    }
    return null;
  }, [displayedMessages]);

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
      { id: 'live', icon: <MessageSquare size={15} />, name: liveTitle, note: liveNote, deletable: false },
      ...archived.map((item) => {
        const d = draftByThread[item.id]?.trim();
        return {
          id: item.id,
          icon: <History size={15} />,
          name: item.title,
          note: d
            ? tr(`草稿：${d.slice(0, 20)}`, `Draft: ${d.slice(0, 20)}`)
            : tr(`历史 · ${formatShortTime(item.savedAt)}`, `Past · ${formatShortTime(item.savedAt)}`),
          deletable: true,
        };
      }),
    ];
  }, [isRunning, queue.length, draftByThread, session.messages, liveTitle, archived, tr]);

  const findPrecedingUserIdx = (index: number): number | null => {
    for (let i = index - 1; i >= 0; i -= 1) {
      if (displayedMessages[i]?.role === 'user') return i;
    }
    return null;
  };

  const findPrecedingUserPrompt = (index: number): string | null => {
    const ui = findPrecedingUserIdx(index);
    return ui !== null ? displayedMessages[ui]!.text : null;
  };

  const buildSourcesForAssistant = (
    assistantIdx: number,
    msg: AgentChatMessage,
  ): ThreadCitationSource[] => {
    const sources: ThreadCitationSource[] = [];
    const seen = new Set<string>();
    const prevUserIdx = findPrecedingUserIdx(assistantIdx);
    const turnSteps =
      prevUserIdx !== null ? groupedSteps.byUserMsgIdx.get(prevUserIdx) ?? [] : [];
    const quote = shouldShowCitation(msg) ? extractCitationSnippet(msg.text) : undefined;

    for (const step of turnSteps) {
      const rawUrl = step.url?.trim();
      if (!rawUrl || seen.has(rawUrl)) continue;
      seen.add(rawUrl);
      const matchedTab = realTabs.find((tab) => tab.url === rawUrl) ?? null;
      sources.push({
        id: `src:${rawUrl}`,
        title: matchedTab?.title || step.title || domainOfUrl(rawUrl),
        domain: domainOfUrl(rawUrl),
        tabId: matchedTab?.id,
        url: rawUrl,
        quote: matchedTab ? quote : undefined,
      });
    }

    if (shouldShowCitation(msg) && citationTabId) {
      const matchedTab = realTabs.find((tab) => tab.id === citationTabId) ?? null;
      const tabUrl = matchedTab?.url ?? '';
      if (!tabUrl || !seen.has(tabUrl)) {
        sources.push({
          id: `tab:${citationTabId}`,
          title: citationTitle,
          domain: tabUrl ? domainOfUrl(tabUrl) : tr('当前标签页', 'Active tab'),
          tabId: citationTabId,
          url: tabUrl || undefined,
          quote,
        });
      }
    }

    return sources;
  };

  const handleSelectCitationSource = (src: ThreadCitationSource) => {
    if (src.tabId && onFocusSource) {
      onFocusSource(src.tabId, src.quote);
    } else if (src.url && onOpenUrl) {
      onOpenUrl(src.url);
    }
  };

  const citationTabId = activeTab && !activeTab.isNewTab ? activeTab.id : session.activeTabId;
  const citationTitle =
    activeTab && !activeTab.isNewTab ? activeTab.title : tr('当前网页', 'Current page');

  const showJumpPill = !editingMsgId && !following && scrollDist > 100;
  const newLinesLabel =
    newLines > 0
      ? isEn
        ? `${newLines} new ${newLines === 1 ? 'line' : 'lines'}`
        : `${newLines} 行新内容`
      : undefined;

  const renderSteps = (steps: AgentPlanStep[], retryPrompt: string | null) => (
    <div className="intra-th-turn-tools">
      <ThreadToolGroup
        steps={steps}
        now={now}
        isEn={isEn}
        onOpenActivity={isViewingLive && steps.some(step => step.action !== 'reply') ? onOpenCollabTab : undefined}
      />
      {retryPrompt && isViewingLive && !isRunning && !isPausedHuman &&
        steps.some((step) => step.status === 'failed' || step.status === 'blocked') && (
          <button
            type="button"
            className="uistack-msg-action-btn"
            disabled={frozen}
            onClick={() => dispatchPrompt(retryPrompt)}
          >
            <RotateCcw size={13} />{tr('重试', 'Retry')}
          </button>
        )}
    </div>
  );

  const toolsOpen = menu !== null && menu !== 'model' && menu !== 'chats';
  const tools: ChatChoice[] = [];
  if (menu === 'plus') {
    if (realTabs.length) {
      tools.push({
        id: 'tabs', name: tr('附加网页', 'Attach page'), icon: <Globe size={16} />,
        note: attachedTab?.title, trailing: <ChevronRight size={14} />,
      });
    }
    tools.push({
      id: 'assistant', name: tr('选择助手', 'Choose assistant'), icon: <Sparkles size={16} />,
      trailing: <span className="chat-picker-hint">{isEn ? activeAssistant.nameEn : activeAssistant.nameZh}<ChevronRight size={14} /></span>,
    });
    if (isViewingLive && !isRunning) {
      tools.push({
        id: 'commands', name: tr('快捷指令', 'Commands'), icon: <Slash size={16} />,
        trailing: <ChevronRight size={14} />,
      });
    }
    if (onToggleRefOverlay && activeTab && !activeTab.isNewTab) {
      tools.push({
        id: 'refs', name: tr('标注网页控件', 'Label page controls'), icon: <Hash size={16} />,
        note: refOverlaySummary || undefined,
        trailing: <span className="chat-picker-switch" data-on={refOverlayActive} aria-label={refOverlayActive ? tr('已开启', 'On') : tr('已关闭', 'Off')} />,
      });
    }
    if (displayedMessages.length > 0) {
      const canClear = isViewingLive && !!onInsertContextDivider;
      if (canClear) tools.push({
        id: 'clear', name: tr('清除上下文', 'Clear context'), icon: <Scissors size={16} />,
        note: tr('保留历史消息', 'Keep chat history'), divider: true, disabled: isRunning,
      });
      if (onExportMarkdown) tools.push({
        id: 'export', name: tr('导出 Markdown', 'Export Markdown'), icon: <Download size={16} />,
        divider: !canClear,
      });
    }
  }

  const showWelcome =
    isViewingLive && !isRunning && !isPausedHuman && !frozen &&
    !displayedMessages.length && !groupedSteps.leadingSteps.length && !pendingReadRequests.length && !queue.length;
  const page = attachedTab ?? (activeTab?.isNewTab ? null : activeTab);
  const starters = page
    ? isModelConfigured
      ? [
          { icon: FileText, label: tr('总结此页', 'Summarize'), prompt: tr('请总结当前网页的关键内容。', 'Summarize the key points on this page.') },
          { icon: ListFilter, label: tr('提取要点', 'Key facts'), prompt: tr('请从当前网页提取关键事实和数据，整理成表格。', 'Extract key facts and figures from this page into a table.') },
        ]
      : [
          { icon: ScanLine, label: tr('查看页面', 'Inspect page'), prompt: tr('查看当前页面和可操作控件', 'Inspect this page and its controls') },
          { icon: ChevronDown, label: tr('向下滚动', 'Scroll down'), prompt: tr('向下滚动', 'Scroll down') },
        ]
    : [
        { icon: Globe, label: tr('打开网页', 'Open page'), prompt: tr('打开 ', 'Open ') },
        { icon: ScanLine, label: tr('试试报错示例', 'Try sample'), prompt: tr('打开示例报错页并排查原因', 'Open the sample error page and inspect the issue') },
      ];

  return (
    <section ref={rootRef} aria-label={currentTitle} className="uistack-chat-root">
      {toolbar && createPortal(
        <>
          <button
            type="button"
            ref={historyRef}
            data-uistack-chats
            aria-haspopup="dialog"
            aria-expanded={menu === 'chats'}
            aria-label={tr('历史对话', 'Chat history')}
            title={tr('历史对话', 'Chat history')}
            className="icon-btn"
            onClick={() => setMenu((m) => (m === 'chats' ? null : 'chats'))}
          >
            <History size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('新建对话', 'New chat')}
            title={tr('新建对话', 'New chat')}
            onClick={() => {
              handleNewChat();
              window.requestAnimationFrame(() => textareaRef.current?.focus());
            }}
          >
            <SquarePen size={15} />
          </button>
        </>,
        toolbar,
      )}
      <div className="uistack-chat-shell" data-welcome={showWelcome}>
        {menu === 'chats' && (
          <ChatPicker
            label={tr('历史对话', 'Chat history')}
            searchLabel={archived.length ? tr('搜索对话', 'Search chats') : undefined}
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

        {currentArchived && (
          <div className="uistack-archive-banner">
            <span>{tr('历史对话', 'Archive')} · {currentTitle}</span>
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
            <div
              ref={streamRef}
              className="uistack-chat-stream"
              role="log"
              aria-live="polite"
              aria-busy={isViewingLive && isRunning}
            >
              {/* Steps recorded before the first user prompt */}
              {groupedSteps.leadingSteps.length > 0 && renderSteps(groupedSteps.leadingSteps, null)}

              {displayedMessages.map((msg, idx) => {
                if (msg.kind === 'context_divider') {
                  return (
                    <div key={msg.id} className="uistack-context-divider" role="separator">
                      <span>{tr('以上上下文已清除', 'Context cleared above')}</span>
                    </div>
                  );
                }
                if (msg.role === 'user') {
                  const turnSteps = groupedSteps.byUserMsgIdx.get(idx) ?? [];
                  const isEditing = editingMsgId === msg.id;
                  const isUserCopied = copiedMsgId === msg.id;
                  return (
                    <React.Fragment key={msg.id}>
                      <div className="uistack-msg-user-row">
                        {isEditing ? (
                          <div className="uistack-msg-edit-box">
                            <textarea
                              autoFocus
                              aria-label={tr('编辑消息', 'Edit message')}
                              rows={2}
                              value={editingMsgText}
                              onChange={(e) => setEditingMsgText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  setEditingMsgId(null);
                                } else if (
                                  e.key === 'Enter' &&
                                  !e.shiftKey &&
                                  !e.nativeEvent.isComposing
                                ) {
                                  e.preventDefault();
                                  const next = editingMsgText.trim();
                                  setEditingMsgId(null);
                                  if (next && !isRunning && onEditAndResend) {
                                    void onEditAndResend(msg.id, next, {
                                      readOnly: false,
                                      systemPromptAddon: combinedSystemPromptAddon,
                                      temperature,
                                    });
                                  }
                                }
                              }}
                            />
                            <div className="uistack-msg-edit-actions">
                              <button
                                type="button"
                                className="uistack-msg-edit-cancel"
                                onClick={() => setEditingMsgId(null)}
                              >
                                {tr('取消', 'Cancel')}
                              </button>
                              <button
                                type="button"
                                className="uistack-msg-edit-save"
                                disabled={!editingMsgText.trim() || isRunning}
                                onClick={() => {
                                  const next = editingMsgText.trim();
                                  setEditingMsgId(null);
                                  if (next && !isRunning && onEditAndResend) {
                                    void onEditAndResend(msg.id, next, {
                                      readOnly: false,
                                      systemPromptAddon: combinedSystemPromptAddon,
                                      temperature,
                                    });
                                  }
                                }}
                              >
                                {tr('保存并重发', 'Save & send')}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="uistack-msg-user-col">
                            {(() => {
                              const attached =
                                sentAttachmentByPrompt[`${session.sessionId}:${msg.text}`];
                              if (!attached) return null;
                              return (
                                <button
                                  type="button"
                                  className="intra-msg-attach-pill"
                                  title={tr('定位到此网页标签', 'Jump to attached tab')}
                                  onClick={() => onFocusSource?.(attached.tabId)}
                                >
                                  <Globe size={10} aria-hidden="true" />
                                  <span>{attached.title}</span>
                                </button>
                              );
                            })()}
                            <div className="uistack-msg-user-bubble" dir="auto">
                              {msg.text}
                            </div>
                            <div className="uistack-msg-user-actions">
                              <button
                                type="button"
                                className="uistack-msg-action-btn"
                                aria-label={tr('复制消息', 'Copy message')}
                                title={tr('复制消息', 'Copy message')}
                                onClick={() => handleCopy(msg.id, msg.text)}
                              >
                                {isUserCopied ? <Check size={11.5} /> : <Copy size={11.5} />}
                              </button>
                              {isViewingLive && onEditAndResend && !isRunning && (
                                <button
                                  type="button"
                                  className="uistack-msg-action-btn"
                                  aria-label={tr('编辑并重发', 'Edit & resend')}
                                  title={tr('编辑并重发', 'Edit & resend')}
                                  onClick={() => {
                                    setFollow(false);
                                    setEditingMsgId(msg.id);
                                    setEditingMsgText(msg.text);
                                  }}
                                >
                                  <Pencil size={11.5} />
                                </button>
                              )}
                              {isViewingLive && onDeleteMessage && !isRunning && (
                                <ChatDeleteButton
                                  className="uistack-msg-action-btn"
                                  label={tr('删除消息', 'Delete message')}
                                  onDelete={() => onDeleteMessage(msg.id)}
                                />
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                      {turnSteps.length > 0 && renderSteps(turnSteps, msg.text)}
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

                const retryPrompt = findPrecedingUserPrompt(idx);
                const isCopied = copiedMsgId === msg.id;
                const versionCount = msg.versions?.length ?? 0;
                const activeVersionIdx = msg.activeVersionIndex ?? Math.max(0, versionCount - 1);
                const replySources = buildSourcesForAssistant(idx, msg);

                return (
                  <div key={msg.id} className="uistack-msg-assistant" aria-label={tr('助手回复', 'Assistant reply')}>
                    {msg.reasoning && (
                      <ThinkingBlock
                        reasoning={msg.reasoning}
                        durationMs={msg.reasoningMs}
                        isEn={isEn}
                      />
                    )}
                    <div className="uistack-msg-assistant-body">
                      <ChatMarkdown text={msg.text} isEn={isEn} onOpenUrl={onOpenUrl} />
                    </div>
                    {replySources.length > 0 && (
                      <ThreadCitationRow
                        sources={replySources}
                        isEn={isEn}
                        onSelectSource={handleSelectCitationSource}
                      />
                    )}
                    <div className="uistack-msg-actions">
                      {versionCount > 1 && isViewingLive && onSelectMessageVersion && (
                        <span className="uistack-version-pager">
                          <button
                            type="button"
                            className="uistack-version-btn"
                            aria-label={tr('上一版本', 'Previous version')}
                            disabled={activeVersionIdx <= 0}
                            onClick={() => onSelectMessageVersion(msg.id, activeVersionIdx - 1)}
                          >
                            <ChevronLeft size={12} />
                          </button>
                          <span className="uistack-version-label">
                            {activeVersionIdx + 1}/{versionCount}
                          </span>
                          <button
                            type="button"
                            className="uistack-version-btn"
                            aria-label={tr('下一版本', 'Next version')}
                            disabled={activeVersionIdx >= versionCount - 1}
                            onClick={() => onSelectMessageVersion(msg.id, activeVersionIdx + 1)}
                          >
                            <ChevronRight size={12} />
                          </button>
                        </span>
                      )}
                      <button
                        type="button"
                        className="uistack-msg-action-btn"
                        aria-label={tr('复制回答', 'Copy reply')}
                        title={isCopied ? tr('已复制', 'Copied') : tr('复制', 'Copy')}
                        onClick={() => handleCopy(msg.id, msg.text)}
                      >
                        {isCopied ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                      {isViewingLive && onOpenModelSettings && /HTTP 401|HTTP 403|API Key/i.test(msg.text) && (
                        <button
                          type="button"
                          className="uistack-msg-action-btn"
                          aria-label={tr('更新 API Key', 'Update API Key')}
                          onClick={onOpenModelSettings}
                        >
                          <Settings size={11.5} />
                          <span>{tr('更新 API Key', 'Update API Key')}</span>
                        </button>
                      )}
                      {isViewingLive && retryPrompt && !isRunning && (
                        <button
                          type="button"
                          className="uistack-msg-action-btn"
                          aria-label={tr('重新生成', 'Regenerate')}
                          title={tr('重新生成', 'Regenerate')}
                          onClick={() => {
                            if (onRegenerateMessage) {
                              void onRegenerateMessage(msg.id, {
                                readOnly: false,
                                systemPromptAddon: combinedSystemPromptAddon,
                                temperature,
                              });
                            } else {
                              dispatchPrompt(retryPrompt);
                            }
                          }}
                        >
                          <RotateCcw size={11.5} />
                        </button>
                      )}
                      {isViewingLive && onDeleteMessage && !isRunning && (
                        <ChatDeleteButton
                          className="uistack-msg-action-btn"
                          label={tr('删除回复', 'Delete reply')}
                          onDelete={() => onDeleteMessage(msg.id)}
                        />
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Live streaming reply (tokens + collapsible thinking) or 3-dot indicator */}
              {isViewingLive &&
                isRunning &&
                (session.streamingReply &&
                (session.streamingReply.text || session.streamingReply.reasoning) ? (
                  <div className="uistack-msg-assistant is-streaming" role="status" aria-live="polite">
                    {session.streamingReply.reasoning && (
                      <ThinkingBlock
                        reasoning={session.streamingReply.reasoning}
                        isStreaming={!session.streamingReply.text}
                        isEn={isEn}
                      />
                    )}
                    {session.streamingReply.text && (
                      <div className="uistack-msg-assistant-body">
                        <ChatMarkdown
                          text={session.streamingReply.text}
                          isEn={isEn}
                          onOpenUrl={onOpenUrl}
                        />
                        <span className="uistack-stream-cursor" aria-hidden="true" />
                      </div>
                    )}
                  </div>
                ) : (
                  !hasRunningStep && (
                    <div className="intra-thinking-state" role="status" aria-live="polite">
                      <span className="intra-thinking-state__label">{tr('思考中…', 'Thinking…')}</span>
                    </div>
                  )
                ))}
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

        {showWelcome && (
          <div className="uistack-chat-empty">
            <h2>{tr('有什么可以帮你？', 'How can I help?')}</h2>
            <div className="chat-starters">
              {starters.map(({ icon: Icon, label, prompt }) => (
                <button
                  type="button"
                  key={label}
                  disabled={!!draft || voiceState?.status === 'recording'}
                  onClick={() => {
                    setDraft(prompt);
                    window.requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                >
                  <Icon size={14} />{label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Keep decisions in a single, always reachable location outside the scrolling log. */}
        <div className="uistack-composer-dock">
          {/* Docked Decision Card (takeover / login wall / read review) */}
          <div className="chat-pending">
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
              onShow={showDockDecision}
            />

            <ThreadQueuedFollowUps
              items={queue}
              pausedReason={queuePausedReason}
              runningLabel={tr(
                `${activeModel.name} 完成后发送`,
                `Sends when ${activeModel.name} finishes`,
              )}
              isRunning={isRunning}
              editingId={editingQueueId}
              isEn={isEn}
              onEditingChange={setEditingQueueId}
              onUpdateText={(id, text) => {
                setQueue((prev) => prev.map((q) => (q.id === id ? { ...q, text } : q)));
              }}
              onRemove={(id) => {
                setQueue((prev) => {
                  const next = prev.filter((q) => q.id !== id);
                  if (next.length === 0) setQueuePausedReason(null);
                  return next;
                });
              }}
              onMove={handleMoveQueueItem}
              onResume={handleResumeQueue}
            />
          </div>
          <div className="chat-composer-anchor">
            {menu === 'model' && (
              <ChatPicker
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
                        label: tr('模型与 API 设置', 'Model & API settings'),
                        icon: <Settings size={15} />,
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

            {menu === 'plus' && (
              <ChatPicker
                label={tr('工具', 'Tools')}
                triggerSelector="[data-uistack-plus]"
                className="is-above"
                items={tools}
                onClose={closeMenu}
                onPick={id => {
                  if (id === 'tabs' || id === 'assistant' || id === 'commands') {
                    setMenu(id);
                    return;
                  }
                  closeMenu();
                  if (id === 'refs') onToggleRefOverlay?.();
                  if (id === 'clear') onInsertContextDivider?.();
                  if (id === 'export') handleExportMarkdown();
                }}
              />
            )}

            {menu === 'tabs' && (
              <ChatPicker
                label={tr('附加网页', 'Attach page')}
                triggerSelector="[data-uistack-plus]"
                className="is-above"
                searchLabel={tr('搜索标题或域名', 'Search titles or domains')}
                items={realTabs.map(tab => ({
                  id: tab.id,
                  name: tab.title || domainOfUrl(tab.url),
                  note: [tab.id === activeTab?.id && tr('当前页面', 'Active tab'), domainOfUrl(tab.url)].filter(Boolean).join(' · '),
                  icon: <Globe size={15} />,
                }))}
                value={attachedTab?.id ?? ''}
                onBack={() => setMenu('plus')}
                onClose={closeMenu}
                onPick={id => {
                  setAttachedTabForThread(id === attachedTab?.id ? null : id);
                  closeMenu();
                  textareaRef.current?.focus();
                }}
              />
            )}

            {menu === 'commands' && (
              <ChatPicker
                label={tr('快捷指令', 'Commands')}
                triggerSelector="[data-uistack-plus]"
                className="is-above"
                items={CHAT_SLASH_COMMANDS.map(cmd => ({
                  id: cmd.cmd,
                  name: isEn ? cmd.labelEn : cmd.labelZh,
                  note: isEn ? cmd.descEn : cmd.descZh,
                  trailing: <code className="uistack-slash-cmd">{cmd.cmd}</code>,
                  disabled: frozen || isRunning || !isViewingLive,
                }))}
                onBack={() => setMenu('plus')}
                onClose={closeMenu}
                onPick={id => {
                  const picked = CHAT_SLASH_COMMANDS.find(cmd => cmd.cmd === id);
                  closeMenu();
                  if (picked) executeSlashCommand(picked, true);
                  textareaRef.current?.focus();
                }}
              />
            )}

            {menu === 'assistant' && (
              <ChatPicker
                label={tr('选择助手', 'Choose assistant')}
                onBack={() => setMenu('plus')}
                triggerSelector="[data-uistack-plus]"
                items={CHAT_ASSISTANT_PRESETS.map((p) => ({
                  id: p.id,
                  icon: React.createElement(assistantIcons[p.id], { size: 16 }),
                  name: isEn ? p.nameEn : p.nameZh,
                  note: isEn ? p.descEn : p.descZh,
                }))}
                value={assistantId}
                onClose={closeMenu}
                onPick={(id) => {
                  setAssistantId(id);
                  const preset = CHAT_ASSISTANT_PRESETS.find((p) => p.id === id);
                  if (preset) {
                    setAnnouncement(
                      tr(
                        `已切换助手为 ${preset.nameZh}`,
                        `Switched assistant to ${preset.nameEn}`,
                      ),
                    );
                  }
                  closeMenu();
                }}
                className="is-above"
              />
            )}

            {slashOpen && (
              <div
                role="listbox"
                id={slashId}
                ref={slashRef}
                aria-label={tr('快捷指令', 'Slash commands')}
                className="uistack-slash-menu"
              >
                {slashMatches.map((cmd, idx) => (
                  <button
                    key={cmd.cmd}
                    type="button"
                    role="option"
                    id={`${slashId}-${idx}`}
                    tabIndex={-1}
                    aria-selected={idx === Math.min(slashIndex, slashMatches.length - 1)}
                    className={`uistack-slash-item ${
                      idx === Math.min(slashIndex, slashMatches.length - 1) ? 'is-active' : ''
                    }`}
                    onMouseEnter={() => setSlashIndex(idx)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => executeSlashCommand(cmd)}
                  >
                    <code className="uistack-slash-cmd">{cmd.cmd}</code>
                    <span className="uistack-slash-label">{isEn ? cmd.labelEn : cmd.labelZh}</span>
                    <span className="uistack-slash-desc" title={isEn ? cmd.descEn : cmd.descZh}>{isEn ? cmd.descEn : cmd.descZh}</span>
                  </button>
                ))}
              </div>
            )}

            <div className={`intra-composer-shell ${frozen ? 'is-disabled' : ''}`}>
              {isViewingLive &&
                (isRunning ||
                  (session.status === 'stopped' &&
                    dismissedStoppedId !== session.sessionId &&
                    Boolean(lastUserPrompt) &&
                    !isPausedHuman &&
                    dockDecisions.length === 0)) && (
                  <div className={`intra-run-strip ${isRunning ? 'is-running' : 'is-stopped'}`}>
                    <div className="intra-run-strip__left">
                      <span className="intra-run-strip__dot" aria-hidden="true" />
                      <span className="intra-run-strip__label">
                        {isRunning
                          ? (() => {
                              const startMs = session.startedAt ? Date.parse(session.startedAt) : NaN;
                              const sec = Number.isFinite(startMs)
                                ? Math.max(0, Math.floor((now - startMs) / 1000))
                                : 0;
                              const mm = Math.floor(sec / 60);
                              const ss = String(sec % 60).padStart(2, '0');
                              return tr(`运行中 · ${mm}:${ss}`, `Running · ${mm}:${ss}`);
                            })()
                          : tr('已停止', 'Stopped')}
                      </span>
                    </div>
                    <div className="intra-run-strip__actions">
                      {isRunning && onTakeOver && (
                        <button
                          type="button"
                          className="intra-run-strip__btn"
                          onClick={onTakeOver}
                        >
                          <Hand size={11} />
                          <span>{tr('接管', 'Take over')}</span>
                        </button>
                      )}
                      {!isRunning && session.status === 'stopped' && lastUserPrompt && (
                        <>
                          <button
                            type="button"
                            className="intra-run-strip__btn is-primary"
                            onClick={() => dispatchPrompt(lastUserPrompt)}
                          >
                            <RotateCcw size={11} />
                            <span>{tr('重试', 'Retry')}</span>
                          </button>
                          <button
                            type="button"
                            className="intra-run-strip__btn is-icon"
                            aria-label={tr('关闭提示', 'Dismiss')}
                            onClick={() => setDismissedStoppedId(session.sessionId)}
                          >
                            <X size={11.5} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

              <div
                className="uistack-composer-card"
                onMouseDown={(e) => {
                  const target = e.target as HTMLElement;
                  if (!target.closest('button, textarea, input, [role="menu"]')) {
                    window.requestAnimationFrame(() => textareaRef.current?.focus());
                  }
                }}
              >
                {(attachedTab || assistantId !== 'general' || refOverlayActive) && (
                  <div className="intra-attach-tray">
                    {attachedTab && (
                      <span className="intra-attach-chip">
                        <Globe size={11} aria-hidden="true" />
                        <span className="intra-attach-chip__label" title={attachedTab.title}>
                          {attachedTab.title}
                        </span>
                        <button
                          type="button"
                          className="intra-attach-chip__rm"
                          aria-label={tr('移除附加网页', 'Remove attached tab')}
                          onClick={() => setAttachedTabForThread(null)}
                        >
                          <X size={10.5} />
                        </button>
                      </span>
                    )}
                    {assistantId !== 'general' && (
                      <span className="intra-attach-chip is-assistant">
                        <Sparkles size={11} aria-hidden="true" />
                        <span className="intra-attach-chip__label">
                          {isEn ? activeAssistant.nameEn : activeAssistant.nameZh}
                        </span>
                        <button
                          type="button"
                          className="intra-attach-chip__rm"
                          aria-label={tr('恢复通用助手', 'Reset assistant preset')}
                          onClick={() => setAssistantId('general')}
                        >
                          <X size={10.5} />
                        </button>
                      </span>
                    )}
                    {refOverlayActive && onToggleRefOverlay && (
                      <span className="intra-attach-chip is-ref">
                        <Hash size={11} aria-hidden="true" />
                        <span className="intra-attach-chip__label">
                          {tr('控件标注已开启', '@N labels on')}
                        </span>
                        <button
                          type="button"
                          className="intra-attach-chip__rm"
                          aria-label={tr('关闭控件标注', 'Hide @N labels')}
                          onClick={onToggleRefOverlay}
                        >
                          <X size={10.5} />
                        </button>
                      </span>
                    )}
                  </div>
                )}

                {voiceState?.status === 'recording' ? (
                  <div className="intra-voice-bar" role="status" aria-live="polite">
                    <span className="intra-voice-dot" aria-hidden="true" />
                    <span className="intra-voice-label">
                      {tr('正在聆听…', 'Listening…')}
                    </span>
                    <span className="intra-voice-timer intra-th-num">
                      {formatVoiceTimer(voiceState.elapsed)}
                    </span>
                    <div className="intra-voice-actions">
                      <button
                        type="button"
                        className="intra-voice-btn"
                        onClick={() => stopVoiceCapture(true)}
                      >
                        {tr('取消', 'Cancel')}
                      </button>
                      <button
                        type="button"
                        className="intra-voice-btn is-done"
                        onClick={finishVoiceCapture}
                      >
                        {tr('完成', 'Done')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {voiceState?.status === 'error' && (
                      <div className="intra-voice-error" role="alert">
                        <span>{voiceState.error}</span>
                        <button
                          type="button"
                          className="intra-voice-btn"
                          onClick={() => {
                            setVoiceState(null);
                            window.requestAnimationFrame(() => textareaRef.current?.focus());
                          }}
                        >
                          {tr('改为输入', 'Type instead')}
                        </button>
                      </div>
                    )}
                    <textarea
                      ref={textareaRef}
                      rows={1}
                      aria-label={tr('消息', 'Message')}
                      className="uistack-composer-textarea"
                      aria-controls={slashOpen ? slashId : undefined}
                      aria-activedescendant={slashOpen ? `${slashId}-${slashIndex}` : undefined}
                      aria-autocomplete="list"
                      aria-description={page?.title}
                      value={draft}
                      disabled={frozen}
                      placeholder={
                        frozen
                          ? tr('已暂停所有 AI 访问', 'AI access paused')
                          : isRunning
                            ? onSteer
                              ? tr('调整下一步…', 'Guide the next step…')
                              : tr('添加追问…', 'Queue a follow-up…')
                            : page
                              ? tr('询问这个网页…', 'Ask about this page…')
                              : tr('输入问题或任务…', 'Ask anything…')
                      }
                      onChange={(e) => {
                        setDraft(e.target.value);
                        setSlashIndex(0);
                      }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (slashOpen) {
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setSlashIndex((i) => (i + 1) % slashMatches.length);
                            return;
                          }
                          if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
                            return;
                          }
                          if (e.key === 'Enter' || e.key === 'Tab') {
                            e.preventDefault();
                            const picked = slashMatches[Math.min(slashIndex, slashMatches.length - 1)];
                            if (picked) executeSlashCommand(picked);
                            return;
                          }
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            setDraft('');
                            return;
                          }
                        }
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
                        if (
                          e.altKey &&
                          e.key === 'Enter' &&
                          !e.shiftKey &&
                          !e.nativeEvent.isComposing &&
                          isViewingLive &&
                          isRunning &&
                          draft.trim()
                        ) {
                          e.preventDefault();
                          handleQueue();
                          return;
                        }
                        if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          handleSubmit();
                        }
                      }}
                    />
                  </>
                )}

                <div className="uistack-composer-bar">
                  <div className="uistack-composer-tools">
                    <button
                      type="button"
                      data-uistack-plus
                      aria-haspopup="dialog"
                      aria-expanded={toolsOpen}
                      aria-label={tr('附加网页或快捷工具', 'Attach tab or tools')}
                      title={tr('附加网页、助手、快捷指令与 @N 标注', 'Attach tab, assistant, / commands & @N')}
                      className={`intra-plus-btn ${toolsOpen ? 'is-open' : ''}`}
                      disabled={frozen}
                      onClick={() => setMenu(toolsOpen ? null : 'plus')}
                    >
                      <Plus size={18} strokeWidth={1.8} />
                    </button>

                    <button
                      type="button"
                      data-uistack-model
                      aria-haspopup="dialog"
                      aria-expanded={menu === 'model'}
                      className="uistack-model-btn"
                      title={activeModel.name}
                      aria-label={tr(`选择模型，当前 ${activeModel.name}`, `Choose model, currently ${activeModel.name}`)}
                      onClick={() => setMenu((m) => (m === 'model' ? null : 'model'))}
                    >
                      <span className="uistack-model-btn-label">
                        {activeModel.id === 'fixture' ? tr('离线模式', 'Offline') : activeModel.name}
                      </span>
                      <ChevronDown
                        size={12}
                        className={`uistack-chat-chevron ${menu === 'model' ? 'is-open' : ''}`}
                      />
                    </button>
                  </div>

                  <div className="uistack-composer-actions">
                    {isViewingLive &&
                      session.budget &&
                      session.budget.promptCharsUsed > 0 &&
                      session.budget.maxPromptCharsBudget > 0 &&
                      (() => {
                        const ratio = Math.min(
                          1,
                          session.budget.promptCharsUsed / session.budget.maxPromptCharsBudget,
                        );
                        const pct = Math.round(ratio * 100);
                        const r = 6;
                        const c = 2 * Math.PI * r;
                        const dash = c * (1 - ratio);
                        const savedLabel =
                          session.budget.deltaSavedChars > 0
                            ? ` · ${tr('省', 'Saved')} ${
                                session.budget.deltaSavedChars >= 1000
                                  ? `${(session.budget.deltaSavedChars / 1000).toFixed(1)}k`
                                  : session.budget.deltaSavedChars
                              }`
                            : '';
                        return (
                          <span
                            className={`intra-ctx-ring ${ratio >= 0.8 ? 'is-warn' : ''}`}
                            title={tr(
                              `调用 ${session.budget.modelCalls}/${session.budget.maxModelCalls} · 上下文 ${pct}%${savedLabel}`,
                              `Calls ${session.budget.modelCalls}/${session.budget.maxModelCalls} · Context ${pct}%${savedLabel}`,
                            )}
                            aria-label={tr(`上下文占用 ${pct}%`, `Context ${pct}%`)}
                          >
                            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                              <circle
                                cx="8"
                                cy="8"
                                r={r}
                                fill="none"
                                stroke="currentColor"
                                strokeOpacity="0.16"
                                strokeWidth="1.8"
                              />
                              <circle
                                cx="8"
                                cy="8"
                                r={r}
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.8"
                                strokeLinecap="round"
                                strokeDasharray={c}
                                strokeDashoffset={dash}
                                transform="rotate(-90 8 8)"
                              />
                            </svg>
                          </span>
                        );
                      })()}

                    {speechSupported && !frozen && !isRunning && voiceState?.status !== 'recording' && (
                      <button
                        type="button"
                        className="intra-mic-btn"
                        aria-label={tr('语音输入', 'Voice input')}
                        title={tr('语音输入到草稿', 'Dictate into draft')}
                        onClick={startVoiceCapture}
                      >
                        <Mic size={17} strokeWidth={1.8} />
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
                            title={tr('完成后再发送 (⌥Enter)', 'Queue for after this run (⌥Enter)')}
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
                          title={tr('加入追问队列 (⌥Enter)', 'Add to queue (⌥Enter)')}
                          disabled={frozen}
                          onClick={handleQueue}
                        >
                          <ArrowUp size={18} strokeWidth={2.3} />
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
                        <ArrowUp size={18} strokeWidth={2.3} />
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="chat-safety-note">
          <ShieldCheck size={12} />
          {frozen
            ? tr('点击顶部暂停按钮可恢复访问', 'Resume access from the top bar')
            : tr('敏感操作需你亲自完成', 'Sensitive actions require your input')}
        </div>
      </div>

      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </section>
  );
};
