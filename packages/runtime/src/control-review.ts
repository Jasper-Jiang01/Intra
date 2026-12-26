import type { InteractiveRefEntry } from '@intra/browser-engine';

export type ReviewFocus = 'protected' | 'editable' | 'navigation' | 'other' | 'empty';
export type ReviewStage = 'inspect' | 'verify' | 'recount' | 'confirmed' | 'disagree' | 'blocked' | 'changed' | 'provider' | 'invalid' | 'cancelled';

export interface ControlReview {
  tabId: string;
  documentVersion: string;
  stage: ReviewStage;
  focus?: ReviewFocus;
  count?: number;
}

export type ControlCounts = Record<Exclude<ReviewFocus, 'empty'>, number>;

export function countControls(refs: readonly InteractiveRefEntry[]): ControlCounts {
  const counts = { protected: 0, editable: 0, navigation: 0, other: 0 };
  for (const ref of refs) {
    if (ref.locked) counts.protected++;
    else if (/^(input|textarea|select)$/i.test(ref.tag) || ref.role === 'textbox') counts.editable++;
    else if (ref.tag.toLowerCase() === 'a' || ref.role === 'link') counts.navigation++;
    else counts.other++;
  }
  return counts;
}

export function countLocks(refs: readonly InteractiveRefEntry[]) {
  const counts = { credentials: 0, submission: 0, navigation: 0, other: 0 };
  for (const ref of refs) {
    if (!ref.locked) continue;
    if (ref.lockReason === 'password_or_secret') counts.credentials++;
    else if (ref.lockReason === 'destructive_or_submit') counts.submission++;
    else if (ref.lockReason === 'navigation_chrome') counts.navigation++;
    else counts.other++;
  }
  return counts;
}

const priority = ['protected', 'editable', 'navigation', 'other'] as const;
const rules = 'Priority from highest to lowest: protected, editable, navigation, other. ' +
  'Use empty only when all counts are zero. Return one JSON object and no prose.';

export const inspectorPrompt = 'You inspect browser control counts. Select the highest priority nonzero category ' +
  'for a second agent to investigate. Output {"focus":"category","count":integer}. ' + rules;
const finalReview = 'You independently verify a proposal against fresh browser control counts. ' +
  'Accept only if the proposed category has the highest priority and its count is exact. ' +
  'Output {"verdict":"confirm"} or {"verdict":"disagree"}. ' + rules;

export const reviewerPrompt = finalReview + ' If protected controls need more detail, you may instead ' +
  'request one fresh breakdown from the inspector with {"verdict":"recount"}.';
export const followUpPrompt = finalReview + ' You requested a breakdown of protected controls. ' +
  'Check that its sum matches the protected count before deciding.';

export function wantsRecount(raw: string): boolean {
  const value = object(raw);
  return value?.verdict === 'recount' && Object.keys(value).length === 1;
}

function object(raw: string): Record<string, unknown> | undefined {
  if (raw.length > 256) return;
  try {
    const parsed = JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/, '$1'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* A malformed reply never becomes a command or another agent's prompt. */ }
}

export function proposal(raw: string): { focus: ReviewFocus; count: number } | undefined {
  const value = object(raw);
  if (!value || Object.keys(value).length !== 2 || typeof value.count !== 'number' ||
      !Number.isSafeInteger(value.count) || value.count < 0 || value.count > 100000 ||
      ![...priority, 'empty'].some((key) => key === value.focus)) return;
  return { focus: value.focus as ReviewFocus, count: value.count };
}

export function verdict(raw: string, prior: NonNullable<ReturnType<typeof proposal>>, counts: ControlCounts): ReviewStage {
  const value = object(raw);
  if (!value || Object.keys(value).length !== 1 || !['confirm', 'disagree'].some((v) => v === value.verdict)) return 'invalid';
  const expected = priority.find((key) => counts[key] > 0);
  return value.verdict === 'confirm' && prior.focus === (expected ?? 'empty') &&
    prior.count === (expected ? counts[expected] : 0) ? 'confirmed' : 'disagree';
}
