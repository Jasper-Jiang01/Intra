import { DEEPSEEK_FLASH, DEEPSEEK_URL, isDeepSeekEndpoint } from '@intra/models';
import type {
  ComparePlansConstraints,
  Run,
  RuntimeEvent,
} from '@intra/runtime';
import type {
  ModelSettingsView,
  PendingExternalApproval,
} from '../../shared/ipc-types.ts';
import type { PermissionDecision } from '@/components/ui/permission-request';
import type { ToolCallStatus } from '@/components/ui/tool-call-card';
import type { MessageKey, MessageParams } from '@/i18n/index.tsx';

export type ActiveSurface =
  | { kind: 'web'; tabId: string }
  | { kind: 'task'; taskId: string };

export interface ExternalApprovalEntry {
  request: PendingExternalApproval;
  decision: PermissionDecision | null;
}

export interface DerivedToolCallItem {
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

export interface ModelPreset {
  id: string;
  name: string;
  description: string;
  mode: 'fixture' | 'byok';
  baseUrl: string;
  modelId: string;
  requiresKey: boolean;
}

export const MODEL_PRESETS: ModelPreset[] = [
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
    name: 'DeepSeek Flash',
    description: 'DeepSeek · 中文理解与对比强',
    mode: 'byok',
    baseUrl: DEEPSEEK_URL,
    modelId: DEEPSEEK_FLASH,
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

export function parseSiteDomain(rawUrl: string, fallback: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '') || fallback;
  } catch {
    return fallback;
  }
}

export function detectPresetId(settings: ModelSettingsView | null): string {
  if (!settings || settings.mode === 'fixture') return 'fixture';
  const found = MODEL_PRESETS.find(
    (p) =>
      p.id !== 'fixture' &&
      p.id !== 'custom' &&
      (p.id === 'deepseek' ? isDeepSeekEndpoint(settings.baseUrl) : settings.baseUrl.startsWith(p.baseUrl)) &&
      settings.modelId === p.modelId,
  );
  return found ? found.id : 'custom';
}

/** Determine whether user input in the Start Page Unified Bar is a URL, a Web Search, or an Agent Task */
export function classifyStartInput(raw: string, openWebCount: number): 'url' | 'search' | 'agent' {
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
    /(对比|比较|总结|提炼|挑|选出|推荐|预算|哪家|哪个好|分析这|帮我|\bcompare\b|\bsummarize\b|\brecommend\b|\bbudget\b|\bpricing\b|\bextract\b)/i.test(
      trimmed,
    ) ||
    (openWebCount > 0 && /[？?]/.test(trimmed));
  return hasTaskSignal ? 'agent' : 'search';
}

export function parseConversationalConstraintPatch(
  text: string,
  current: ComparePlansConstraints,
): Partial<ComparePlansConstraints> | null {
  const isShortAdjustment =
    text.length <= 56 &&
    /(改|换|如果|若是|变成|调|放宽|降到|升到|试试|呢|席|人|预算|年付|月付|访客|\bseats?\b|\bbudget\b|\bannual\b|\bmonthly\b|\bguests?\b|\btry\b)/i.test(
      text,
    ) &&
    !/(对比这|总结这|读取|新网页)/.test(text);

  if (!isShortAdjustment) return null;

  const patch: Partial<ComparePlansConstraints> = {};
  let matched = false;

  const seatMatch = text.match(/(\d+)\s*(?:个人|人|席|seats?\b|users?\b)/i);
  if (seatMatch?.[1]) {
    patch.seats = Math.max(1, Number(seatMatch[1]));
    matched = true;
  }

  const budgetMatch =
    text.match(/(?:预算|budget)[^\d]*(\d+)/i) ??
    (!seatMatch ? text.match(/(\d{3,6})\s*(?:元|块)/) : null);
  if (budgetMatch?.[1]) {
    patch.monthly_budget_cny = Math.max(50, Number(budgetMatch[1]));
    matched = true;
  }

  if (/(按年|年付|\bannual\b|\byearly\b)/i.test(text)) {
    patch.billing = 'annual';
    matched = true;
  } else if (/(按月|月付|\bmonthly\b)/i.test(text)) {
    patch.billing = 'monthly';
    matched = true;
  } else if (/(不限周期|周期不限|\bany cycle\b)/i.test(text)) {
    patch.billing = 'any';
    matched = true;
  }

  if (/(不要访客|无需访客|不需要访客|去掉访客|\bno guests?\b|\bwithout guests?\b)/i.test(text)) {
    patch.required_features = current.required_features.filter((f) => f !== 'guests');
    matched = true;
  } else if (/(要访客|支持访客|加上访客|\bwith guests?\b|\brequire guests?\b)/i.test(text)) {
    patch.required_features = Array.from(new Set([...current.required_features, 'guests']));
    matched = true;
  }

  return matched ? patch : null;
}

export function describeRunPrompt(
  taskGoal: string,
  run: Run,
  index: number,
  t: (key: MessageKey, params?: MessageParams) => string,
  customPrompt?: string,
): string {
  if (customPrompt) return customPrompt;
  if (index === 0) return taskGoal;
  const c = run.constraints;
  const cycle =
    c.billing === 'monthly'
      ? t('compare.cycleMonthly')
      : c.billing === 'annual'
        ? t('compare.cycleAnnual')
        : t('compare.cycleAny');
  const guests = c.required_features.includes('guests')
    ? t('compare.guestsRequired')
    : t('compare.guestsOptional');
  return t('compare.rerunPrompt', {
    seats: c.seats,
    budget: c.monthly_budget_cny,
    cycle,
    guests,
  });
}

export function buildToolCallItems(
  events: RuntimeEvent[],
  t: (key: MessageKey, params?: MessageParams) => string,
): DerivedToolCallItem[] {
  const items: DerivedToolCallItem[] = [];
  const stepIndex = new Map<string, number>();

  for (const ev of events) {
    const ts = Date.parse(ev.timestamp) || Date.now();
    const p = ev.payload ?? {};

    if (ev.type === 'step.started' || ev.type === 'step.succeeded' || ev.type === 'step.failed') {
      const stepId = String(p.stepId ?? `seq_${ev.seq}`);
      const kind = String(p.kind ?? 'step');
      const sourceLabel = String(p.sourceTitle ?? p.sourceId ?? t('compare.runtimeFallback'));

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
              ? String(p.error ?? p.reason ?? t('compare.execError'))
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
            ? t('compare.injectionBlocked')
            : t('compare.grantExpired'),
        status: 'error',
        startedAt: ts,
        duration: 1,
        error: String(p.reason ?? 'permission_denied'),
      });
    } else if (ev.type === 'budget.exceeded') {
      items.push({
        id: `budget_${ev.seq}`,
        name: 'budget_guard',
        summary: t('compare.budgetExceeded'),
        status: 'error',
        startedAt: ts,
        duration: 1,
        error: 'budget.exceeded',
      });
    }
  }

  return items;
}
