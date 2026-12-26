import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Globe,
  Hash,
  Pencil,
  Scissors,
  Settings,
  Slash,
  Sparkles,
  Square,
  Bug,
  BookOpen,
  Table2,
  X,
} from 'lucide-react';
import type { AgentChatMessage, AgentPlanStep, AgentSessionState } from '@intra/runtime';
import type { BrowserTabInfo } from '../../shared/ipc-types.ts';
import { ChatPicker, ChatDeleteButton, type ChatChoice } from '@/components/ui/chat-picker';
import { ChatIcon } from './ui/chat-icon';
import { ChatMarkdown, ThinkingBlock } from '@/components/ui/chat-markdown';
import {
  chatStepTitle,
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
  fields?: number;
}

export interface AgentChatComposerPanelProps {
  toolbar?: HTMLDivElement | null;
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
  onResumeAccess?: () => void;
  denial?: { client: string; fields?: number };
  onDismissDenial?: () => void;
  review?: React.ReactNode;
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
  onRejectReadRequest, onResumeAccess, denial, onDismissDenial, review,
}) => {
  const { locale, t } = useI18n();
  const isEn = locale === 'en';
  const tr = useCallback((zh: string, en: string) => (isEn ? en : zh), [isEn]);

  const rootRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const menuOpenRef = useRef<ChatMenu | null>(null);
  const [allModels, setAllModels] = useState(false);
  const [menu, setMenu] = useState<ChatMenu | null>(null);
  const slashRef = useRef<HTMLDivElement>(null);
  const slashId = React.useId();
  const [assistantId, setAssistantId] = useState<string>('general');
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingMsgText, setEditingMsgText] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const [moreId, setMoreId] = useState<string | null>(null);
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
    if (menu !== 'model') setAllModels(false);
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
  const locked = frozen || isPausedHuman || pendingReadRequests.length > 0 || !!review;
  const slashOpen = menu === null && isViewingLive && !isRunning && !locked && slashMatches.length > 0;
  useEffect(() => {
    if (!locked && !isRunning) return;
    setViewingThreadId('live');
    setMenu(null);
    setEditingMsgId(null);
    stopVoiceCapture();
  }, [locked, isRunning, stopVoiceCapture]);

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
  const hasRunningStep = displayedSteps.some(s => !s.principalId && s.status === 'running');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hasRunningStep && !isRunning) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), hasRunningStep ? 100 : 1000);
    return () => window.clearInterval(t);
  }, [hasRunningStep, isRunning]);

  const liveTitle = useMemo(() => {
    const firstUser = session.messages.find((m) => m.role === 'user');
    if (firstUser) return firstUser.text.slice(0, 28);
    if (session.goal.trim()) return session.goal.trim();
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
    (rawText: string, readOnly = false, targetTabId?: string | null) => {
      const cleaned = rawText.trim();
      if (!cleaned || locked) return;
      onDismissDenial?.();
      const effectiveTabId = targetTabId === null ? undefined : targetTabId ?? attachedTab?.id;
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
      locked, onDismissDenial,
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

    const lastLocal = session.steps.findLast(s => !s.principalId);
    const failed = lastLocal?.status === 'failed' || lastLocal?.status === 'blocked';
    if (prev === 'running' && queue.length && (locked || editingQueueId || failed)) {
      setQueuePausedReason(tr('队列已暂停，请确认后继续', 'Queue paused. Confirm to resume.'));
      return;
    }
    if (prev === 'running' && session.status === 'stopped') {
      if (queue.length > 0) {
        setQueuePausedReason(tr('已停止，队列已暂停', 'Stopped — queue paused'));
      }
      return;
    }

    if (
      prev === 'running' &&
      (session.status === 'completed' || session.status === 'idle') &&
      !queuePausedReason &&
      !editingQueueId &&
      queue.length > 0 &&
      !locked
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
      const currentPartition = currentTabId ? activeTab?.partition : undefined;
      const currentDocVer = currentTabId ? activeTab?.documentVersion : undefined;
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
      dispatchPrompt(next.text, Boolean(next.readOnly), next.targetTabId ?? null);
    }
  }, [
    session.status,
    session.steps,
    session.sessionId,
    selectedModelId,
    activeTab,
    queue,
    queuePausedReason,
    locked,
    editingQueueId,
    frozen,
    dispatchPrompt,
    tr,
  ]);

  const handleSteer = () => {
    const text = draft.trim();
    if (!text || locked || !onSteer) return;
    setDraft('');
    void onSteer(text);
    setAnnouncement(tr('已发送实时纠偏', 'Sent live steering'));
  };

  const handleQueue = () => {
    if (!isRunning || !isViewingLive) return;
    const text = draft.trim();
    if (!text || locked) return;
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
    if (!text || locked) return;
    const command = slashOpen && slashMatches[slashIndex];
    if (command) {
      executeSlashCommand(command);
      return;
    }

    if (isRunning) {
      if (!isViewingLive) return;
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
    if (locked || editingQueueId || isRunning || !queue.length) return;
    setQueuePausedReason(null);
    const [next, ...rest] = queue;
    setQueue(rest);
    if (next) dispatchPrompt(next.text, Boolean(next.readOnly), activeTab?.isNewTab ? null : activeTab?.id ?? null);
  };

  const handleNewChat = () => {
    if (locked || isRunning) return;
    setMenu(null);
    setEditingMsgId(null);
    setMoreId(null);
    onDismissDenial?.();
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
    const selector = menuOpenRef.current === 'model' ? '[data-uistack-model]' : '[data-uistack-plus]';
    rootRef.current?.querySelector<HTMLButtonElement>(selector)?.focus();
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
    () => displayedSteps.findLast(s => !s.principalId && s.status === 'paused_human') ?? null,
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
        badge: session.demoResultPending ? tr('等待确认', 'Confirm')
          : pausedStep?.checkpointStale ? tr('页面已更新', 'Page changed') : tr('请在网页中完成确认', 'Confirm on the page'),
        icon: <ChatIcon name={pausedStep?.checkpointStale ? 'Refresh' : 'Takeover'} />,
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
      });
    }

    for (const req of pendingReadRequests) {
      items.push({
        id: `read:${req.requestId}`,
        badge: tr('允许读取这条记录吗？', 'Allow this read?'),
        icon: <ChatIcon name="Pending" />,
        question: tr('你可以先查看具体字段。拒绝后不会发送页面内容。', 'Check the exact fields first. Reject to share nothing.'),
        facts: [
          { label: tr('申请方', 'Client'), value: req.clientLabel },
          { label: tr('页面', 'Page'), value: req.pageTitle },
          { label: tr('目的', 'Purpose'), value: req.reason },
          { label: tr('范围', 'Scope'), value: req.fields === undefined ? tr('脱敏预览 · 仅限本次', 'Redacted · once')
            : tr(req.fields + ' 个脱敏字段 · 仅限本次', req.fields + ' redacted fields · once') },
        ],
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
          ?.querySelector<HTMLElement>('.chat-buttons button')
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
    const entries = [
      { id: 'live', name: liveTitle, savedAt: session.messages.at(-1)?.timestamp, deletable: false },
      ...archived.map(({ id, title, savedAt }) => ({ id, name: title, savedAt, deletable: true })),
    ];
    const today = new Date();
    const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    return entries.map(item => {
      const date = item.savedAt ? new Date(item.savedAt) : today;
      const age = (day(today) - day(date)) / 86400000;
      return { ...item, icon: <ChatIcon name="Chat" />,
        group: age <= 0 ? tr('今天', 'Today') : age === 1 ? tr('昨天', 'Yesterday')
          : age < 7 ? tr('过去 7 天', 'Past 7 days') : tr('更早', 'Earlier'),
        trailing: <time>{item.savedAt ? age < 2 ? formatShortTime(item.savedAt)
          : date.toLocaleDateString(isEn ? 'en' : 'zh-CN', { month: 'short', day: 'numeric' }) : tr('当前', 'Live')}</time> };
    });
  }, [session.messages, liveTitle, archived, tr, isEn]);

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
      const matchedTab = realTabs.find(tab => tab.url === rawUrl && (!step.tabId || tab.id === step.tabId));
      if (!matchedTab && !/^https?:/i.test(rawUrl)) continue;
      sources.push({
        id: `src:${rawUrl}`,
        title: matchedTab?.title || chatStepTitle(step, isEn) || domainOfUrl(rawUrl),
        domain: rawUrl.startsWith('file:') ? tr('内置示例', 'Built-in example') : domainOfUrl(rawUrl),
        tabId: matchedTab?.id,
        url: rawUrl,
        quote: matchedTab ? quote : undefined,
      });
    }

    if (!sources.length && isViewingLive && assistantIdx === displayedMessages.length - 1 && shouldShowCitation(msg) && citationTabId) {
      const matchedTab = realTabs.find((tab) => tab.id === citationTabId) ?? null;
      const tabUrl = matchedTab?.url ?? '';
      if (tabUrl && !seen.has(tabUrl)) {
        sources.push({
          id: `tab:${citationTabId}`,
          title: citationTitle,
          domain: tabUrl.startsWith('file:') ? tr('内置示例', 'Built-in example') : domainOfUrl(tabUrl),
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

  const citationTabId = session.activeTabId;
  const citationTitle =
    realTabs.find(tab => tab.id === citationTabId)?.title ?? tr('当前网页', 'Current page');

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
      {retryPrompt && isViewingLive && !isRunning && !locked &&
        steps === groupedSteps.byUserMsgIdx.get(displayedMessages.findLastIndex(m => m.role === 'user')) &&
        steps.at(-1)?.status === 'failed' && !steps.at(-1)?.humanOnly && (
          <section className="chat-box">
            <h3><ChatIcon name="Error" />{tr('任务未完成', 'Task incomplete')}</h3>
            <p>{steps.at(-1)?.detail || steps.at(-1)?.title}</p>
            <div className="chat-buttons">
              <button onClick={() => dispatchPrompt(retryPrompt)}>{tr('重试原指令', 'Retry prompt')}</button>
              <button onClick={() => {
                setAttachedTabForThread(null);
                setDraft(tr('查看当前页面和可操作控件', 'Inspect this page and its controls'));
                textareaRef.current?.focus();
              }}>{tr('根据当前页继续', 'Use current page')}</button>
            </div>
          </section>
        )}
    </div>
  );

  const toolsOpen = menu !== null && menu !== 'model';
  const tools: ChatChoice[] = [];
  if (menu === 'plus') {
    tools.push(
      { id: 'current', name: tr('添加当前网页', 'Add current page'), icon: <ChatIcon name="Globe" />,
        disabled: !activeTab || activeTab.isNewTab, trailing: <span className="chat-picker-hint">⌘ ⇧ A</span> },
      { id: 'tabs', name: tr('选择打开的标签页', 'Choose an open tab'), icon: <ChatIcon name="Tabs" />,
        disabled: !realTabs.length, trailing: <ChatIcon name="Right" /> },
      { id: 'model', name: tr('选择模型', 'Select model'), icon: <ChatIcon name="Settings" />,
        divider: true, trailing: <ChatIcon name="Right" /> },
      { id: 'sample', name: tr('试试报错示例', 'Try sample error'), icon: <ChatIcon name="Sample" />, disabled: isRunning },
      { id: 'new-chat', divider: true, name: tr('新建对话', 'New chat'), icon: <ChatIcon name="SquarePen" />, disabled: isRunning },
      { id: 'chats', name: tr('历史对话', 'Chat history'), icon: <ChatIcon name="History" />, trailing: <ChatIcon name="Right" />, disabled: isRunning },
    );
    tools.push({
      id: 'assistant', divider: true, name: tr('选择助手', 'Choose assistant'), icon: <Sparkles size={16} />,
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
    isViewingLive && !denial && !isRunning && !locked &&
    !displayedMessages.length && !groupedSteps.leadingSteps.length && !pendingReadRequests.length && !queue.length;
  const page = attachedTab ?? (activeTab?.isNewTab ? null : activeTab);
  const idle = showWelcome && !draft && !attachedTab && !menu && !voiceState;
  const runningStep = displayedSteps.findLast(s => !s.principalId && s.status === 'running' && s.action !== 'reply');
  const stopped = isViewingLive && !locked && session.status === 'stopped' && lastUserPrompt &&
    displayedSteps.findLast(step => !step.principalId)?.status !== 'failed';
  const fillDraft = (prompt: string) => {
    setDraft(prompt);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  useEffect(() => {
    if (locked || !activeTab || activeTab.isNewTab) return;
    const attach = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.code !== 'KeyA' || rootRef.current?.closest('[inert]')) return;
      e.preventDefault();
      setAttachedTabForThread(activeTab.id);
      setMenu(null);
      textareaRef.current?.focus();
    };
    window.addEventListener('keydown', attach);
    return () => window.removeEventListener('keydown', attach);
  }, [locked, activeTab, setAttachedTabForThread]);

  return (
    <section ref={rootRef} aria-label={currentTitle} className="uistack-chat-root">
      <div className="uistack-chat-shell" data-welcome={showWelcome} data-idle={idle} data-locked={locked}>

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
                              {isViewingLive && onEditAndResend && !locked && !isRunning && (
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
                              {isViewingLive && onDeleteMessage && !locked && !isRunning && (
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
                        {isCopied ? <Check size={12} /> : <ChatIcon name="Copy" />}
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
                      {isViewingLive && retryPrompt && !locked && !isRunning && (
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
                          <ChatIcon name="Retry" />
                        </button>
                      )}
                      {isViewingLive && onDeleteMessage && !locked && !isRunning && (
                        <>
                          <button className="uistack-msg-action-btn" aria-expanded={moreId === msg.id}
                            aria-label={tr('更多操作', 'More actions')}
                            onClick={() => setMoreId(moreId === msg.id ? null : msg.id)}>
                            <ChatIcon name="More" />
                          </button>
                          {moreId === msg.id && <>
                            {onExportMarkdown && <button className="uistack-msg-action-btn" onClick={handleExportMarkdown}>
                              {tr('导出对话', 'Export chat')}
                            </button>}
                            <ChatDeleteButton className="uistack-msg-action-btn" label={tr('删除回复', 'Delete reply')}
                              onDelete={() => onDeleteMessage(msg.id)} />
                          </>}
                        </>
                      )}
                    </div>
                    {isViewingLive && !locked && !isRunning && idx === displayedMessages.length - 1 &&
                      replySources.length > 0 && !draft && (
                      <div className="chat-suggestions">
                        <button onClick={() => fillDraft(isModelConfigured
                          ? tr('再补一份回归测试清单。', 'Generate a regression checklist.')
                          : tr('查看当前页面和可操作控件', 'Inspect this page and its controls'))}>
                          <ChatIcon name="List" />{isModelConfigured ? tr('生成回归清单', 'Test checklist') : tr('查看页面控件', 'Inspect controls')}
                        </button>
                        <button onClick={() => handleSelectCitationSource(replySources[0]!)}>
                          <ChatIcon name="Open" />{tr('查看来源', 'View source')}
                        </button>
                      </div>
                    )}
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
                  <div className="chat-live" role="status">
                    <ChatIcon name="Think" />{runningStep ? chatStepTitle(runningStep, isEn) : tr('正在思考…', 'Thinking…')}
                    {onTakeOver && runningStep && <button onClick={onTakeOver}>
                      <ChatIcon name="Hand" />{tr('接管', 'Take over')}
                    </button>}
                  </div>
                ))}
              {stopped && <section className="chat-box">
                <h3><ChatIcon name="Stop" />{tr('已停止任务', 'Task stopped')}</h3>
                <p>{tr('已完成的操作会保留。可以编辑原指令后再发送。', 'Completed steps are kept. Edit the prompt to try again.')}</p>
                <button onClick={() => fillDraft(lastUserPrompt!)}><ChatIcon name="Pencil" />{tr('编辑原指令', 'Edit prompt')}</button>
              </section>}
              {isViewingLive && denial && !locked && <section className="chat-box" role="status">
                <h3><ChatIcon name="Verified" />{tr('已拒绝读取', 'Read denied')}</h3>
                <p>{denial.client}{tr(' 未收到此次请求的任何字段。', ' received no fields for this request.')}</p>
                <dl><dt>{tr('已发送', 'Sent')}</dt><dd>0{denial.fields !== undefined && ' / ' + denial.fields}{tr(' 个字段', ' fields')}</dd></dl>
                <button disabled={isRunning} onClick={handleNewChat}><ChatIcon name="New" />{tr('新建对话', 'New chat')}</button>
              </section>}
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
          </div>
        )}

        {/* Keep decisions in a single, always reachable location outside the scrolling log. */}
        <div className="uistack-composer-dock">
          {/* Docked Decision Card (takeover / login wall / read review) */}
          <div className="chat-pending">
            {frozen ? <section className="chat-box" role="status">
              <h3><ChatIcon name="Freeze" />{tr('已暂停全部 AI 访问', 'All AI access paused')}</h3>
              <p>{tr('所有助手都无法继续读取或操作网页。恢复访问后，已停止的任务不会自动重发。', 'Agents cannot read or control pages. Stopped tasks will not restart automatically.')}</p>
              <button className="chat-primary" onClick={onResumeAccess}><ChatIcon name="Resume" />{tr('恢复 AI 访问', 'Resume AI access')}</button>
            </section> : review || <ThreadDockSlot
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
            />}

            {!locked && isViewingLive && <ThreadQueuedFollowUps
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
            />}
            {isViewingLive && !locked && isRunning && runningStep && !queue.length && (
              <div className="chat-between chat-hint">{tr('可随时补充指令', 'Add instructions anytime')}
                <button className="chat-link" onClick={() => draft.trim() ? handleQueue() : textareaRef.current?.focus()}>
                  {tr('添加追问', 'Add follow-up')}
                </button>
              </div>
            )}
          </div>
          <div className="chat-composer-anchor">
            {menu === 'model' && (
              <ChatPicker
                label={tr('选择模型', 'Select model')}
                triggerSelector="[data-uistack-model]"
                items={allModels ? models.map(m => ({
                  id: m.id, icon: <ChatIcon name={m.id === 'fixture' ? 'Offline' : 'Ai'} />,
                  name: m.name, note: m.description || m.badge,
                })) : [
                  { id: 'fixture', name: tr('离线模式', 'Offline'), icon: <ChatIcon name="Offline" />,
                    note: tr('本地查看网页，不调用外部模型', 'Inspect locally without external models') },
                  { id: activeModel.id === 'fixture' ? 'providers' : activeModel.id, icon: <ChatIcon name="Ai" />,
                    name: activeModel.id === 'fixture' ? 'Intra AI' : activeModel.name,
                    note: tr('选择模型服务，或使用已配置的模型', 'Choose a provider or use a configured model') },
                ]}
                onBack={allModels ? () => setAllModels(false) : undefined}
                value={selectedModelId}
                footerAction={
                  onOpenModelSettings
                    ? {
                        label: tr('管理模型', 'Manage models'),
                        icon: <ChatIcon name="Settings" />,
                        onClick: () => {
                          setMenu(null);
                          onOpenModelSettings();
                        },
                      }
                    : undefined
                }
                onClose={closeMenu}
                onPick={(id) => {
                  if (id === 'providers' || (id !== 'fixture' && !allModels)) {
                    setAllModels(true);
                    return;
                  }
                  onSelectModel(id);
                  closeMenu();
                }}
                className="is-above chat-model"
              />
            )}

            {menu === 'chats' && (
              <ChatPicker
                label={tr('历史对话', 'Chat history')}
                searchLabel={tr('搜索对话', 'Search chats')}
                footerAction={!isRunning ? { label: tr('新建对话', 'New chat'), icon: <ChatIcon name="New" />, onClick: handleNewChat } : undefined}
                triggerSelector="[data-uistack-plus]"
                onBack={() => setMenu('plus')}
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
                className="is-above chat-history"
              />
            )}

            {menu === 'plus' && (
              <ChatPicker
                label={tr('工具', 'Tools')}
                triggerSelector="[data-uistack-plus]"
                className="is-above chat-plus"
                items={tools}
                onClose={closeMenu}
                onPick={id => {
                  if (id === 'model' || id === 'tabs' || id === 'assistant' || id === 'commands' || id === 'chats') {
                    setMenu(id);
                    return;
                  }
                  closeMenu();
                  if (id === 'new-chat') {
                    handleNewChat();
                    window.requestAnimationFrame(() => textareaRef.current?.focus());
                    return;
                  }
                  if (id === 'current' && activeTab && !activeTab.isNewTab) {
                    setAttachedTabForThread(activeTab.id);
                    textareaRef.current?.focus();
                  }
                  if (id === 'sample') {
                    setAttachedTabForThread(null);
                    fillDraft(tr('打开示例报错页并排查原因，给出修复建议。', 'Open the sample error page and suggest a fix.'));
                  }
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

            <div className={`intra-composer-shell ${locked ? 'is-disabled' : ''}`}>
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
                        <ChatIcon name="Page" />
                        <span className="intra-attach-chip__label" title={attachedTab.title}>
                          {attachedTab.title}
                        </span>
                        <button
                          type="button"
                          className="intra-attach-chip__rm"
                          aria-label={tr('移除附加网页', 'Remove attached tab')}
                          onClick={() => setAttachedTabForThread(null)}
                        >
                          <ChatIcon name="Remove" />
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
                      disabled={locked}
                      placeholder={frozen ? tr('AI 访问已暂停', 'AI access paused')
                        : locked ? tr('请先处理上方请求', 'Resolve the request above')
                        : isRunning ? tr('调整下一步，或添加追问…', 'Guide the next step or queue a follow-up…')
                        : tr('输入问题或任务…', 'Ask anything…')}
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
                      disabled={locked}
                      onClick={() => setMenu(toolsOpen ? null : 'plus')}
                    >
                      <ChatIcon name={idle ? 'IdlePlus' : 'Plus'} />
                    </button>

                    <button
                      type="button"
                      disabled={locked || isRunning}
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
                      <ChatIcon name={idle ? 'IdleChevron' : 'Down'} />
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

                    {!locked && !isRunning && voiceState?.status !== 'recording' && (
                      <button
                        type="button"
                        disabled={!speechSupported}
                        className="intra-mic-btn"
                        aria-label={tr('语音输入', 'Voice input')}
                        title={speechSupported ? tr('语音输入到草稿', 'Dictate into draft') : tr('当前环境不支持语音输入', 'Dictation unavailable')}
                        onClick={startVoiceCapture}
                      >
                        <ChatIcon name={idle ? 'IdleMic' : 'Mic'} />
                      </button>
                    )}

                    {isRunning ? <>
                      {!locked && <>
                      <button className="uistack-queue-btn" disabled={!draft.trim()} onClick={handleQueue}
                        aria-label={tr('加入排队', 'Queue')} title={tr('完成后发送 (⌥Enter)', 'Queue (⌥Enter)')}>
                        {tr('排队', 'Queue')}
                      </button>
                      {onSteer && draft.trim() && <button className="uistack-steer-btn" onClick={handleSteer}>
                        {tr('纠偏', 'Steer')}
                      </button>}
                      </>}
                      <button className="uistack-stop-btn" aria-label={tr('停止执行', 'Stop')}
                        title={tr('停止执行 (Esc)', 'Stop (Esc)')} onClick={handleStop}>
                        <Square size={10} fill="currentColor" />
                      </button>
                    </> : <button className="uistack-send-btn" aria-label={tr('发送指令', 'Send')}
                      title={tr('发送 (Enter)', 'Send (Enter)')} disabled={!draft.trim() || locked} onClick={handleSubmit}>
                      <ChatIcon name={idle ? 'Send' : 'Arrow'} />
                    </button>}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="chat-safety-note">
          <ChatIcon name={idle ? 'IdleShield' : 'Shield'} />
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
