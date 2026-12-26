/**
 * EgressGateway (design doc §5): one final, zero-body check for data the runtime itself pushes
 * out of the browser — prompts sent to model endpoints and values written into web pages.
 *
 * - Recipient binding: each outbound slot (built-in agent model, task model) has exactly one
 *   user-configured recipient. Switching endpoints revokes the old binding, so a call bound to a
 *   stale endpoint is refused.
 * - Content check: blocks live session taints (cookies / auth headers captured in memory), paired
 *   client tokens, and high-confidence credential patterns. It never rewrites the payload.
 * - Freeze: the global Kill Switch blocks every outbound channel.
 * - Evidence: emits `egress.released` / `egress.blocked` ActivityEvents with channel, recipient
 *   alias and byte count only — never the payload.
 *
 * Scope limit: it cannot see what a recipient does with released data, nor the page's own
 * background network requests (those are governed by the browser session partition).
 */

import { scanForSecretLeak } from '@intra/browser-engine';
import type { ActivityEventLog } from './activity-events.ts';

export type EgressChannel = 'model' | 'page_write';

export type EgressSlot = 'agent_model' | 'task_model' | 'issue_model';

export type EgressBlockReason =
  | 'EGRESS_FROZEN'
  | 'RECIPIENT_NOT_AUTHORIZED'
  | 'SESSION_TAINT_LEAK'
  | 'PAIRED_TOKEN_LEAK'
  | 'CREDENTIAL_PATTERN';

export interface EgressDecision {
  allowed: boolean;
  reasonCode?: EgressBlockReason;
  recipientId: string;
  byteCount: number;
}

const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/, // JWT
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/i, // bearer credential
  /\bsk[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9]{16,}\b/, // provider secret keys
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/, // GitHub tokens
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, // Slack tokens
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

/** Reduces a model context key / endpoint to a zero-body alias (host only, or local/offline). */
export function modelRecipientAlias(contextKey: string | undefined): string {
  if (!contextKey || contextKey === 'offline') return 'model:offline';
  if (/^fixture/i.test(contextKey)) return 'model:local';
  const host = /https?:\/\/([^/:?#\s]+)/i.exec(contextKey)?.[1];
  if (host) {
    const modelId = /:([A-Za-z0-9._-]{1,48})$/.exec(contextKey)?.[1];
    return `model:${host}${modelId ? `:${modelId}` : ''}`.slice(0, 96);
  }
  const safe = contextKey.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 64);
  return `model:${safe || 'custom'}`;
}

export class EgressGateway {
  private readonly bindings = new Map<EgressSlot, string>();
  private readonly options: {
    activityLog?: ActivityEventLog;
    isFrozen?: () => boolean;
    getPairedTokens?: () => readonly string[];
  };

  constructor(options?: {
    activityLog?: ActivityEventLog;
    isFrozen?: () => boolean;
    getPairedTokens?: () => readonly string[];
  }) {
    this.options = options ?? {};
  }

  /** Binds (or with `undefined`, revokes) the single authorized recipient for a slot. */
  bindRecipient(slot: EgressSlot, recipientKey: string | undefined): void {
    if (recipientKey === undefined) {
      this.bindings.delete(slot);
    } else {
      this.bindings.set(slot, recipientKey);
    }
  }

  getBoundRecipient(slot: EgressSlot): string | undefined {
    return this.bindings.get(slot);
  }

  /**
   * Final outbound check. For `model`, `recipientKey` must equal the slot's current binding.
   * For `page_write`, `recipientKey` is the destination origin (already policy-checked upstream).
   */
  check(input: {
    channel: EgressChannel;
    slot?: EgressSlot;
    principalId: string;
    operationId: string;
    recipientKey: string | undefined;
    payload: string | readonly string[];
    sessionTaints?: readonly string[];
    tabRef?: string;
    nowMs?: number;
  }): EgressDecision {
    const joined = typeof input.payload === 'string' ? input.payload : input.payload.join('\n');
    const byteCount = Buffer.byteLength(joined, 'utf8');
    const recipientId =
      input.channel === 'model' ? modelRecipientAlias(input.recipientKey) : (input.recipientKey ?? 'page:unknown');

    let reasonCode: EgressBlockReason | undefined;
    if (this.options.isFrozen?.()) {
      reasonCode = 'EGRESS_FROZEN';
    } else if (
      input.channel === 'model' &&
      (!input.slot || !input.recipientKey || this.bindings.get(input.slot) !== input.recipientKey)
    ) {
      reasonCode = 'RECIPIENT_NOT_AUTHORIZED';
    } else {
      const leak = scanForSecretLeak({
        serializedJson: joined,
        leafStrings: [],
        sessionTaints: input.sessionTaints,
        pairedTokens: this.options.getPairedTokens?.(),
      });
      if (leak.leaked) {
        reasonCode = leak.reason === 'paired_token_leak' ? 'PAIRED_TOKEN_LEAK' : 'SESSION_TAINT_LEAK';
      } else if (CREDENTIAL_PATTERNS.some((re) => re.test(joined))) {
        reasonCode = 'CREDENTIAL_PATTERN';
      }
    }

    const allowed = reasonCode === undefined;
    this.options.activityLog?.append({
      kind: allowed ? 'egress.released' : 'egress.blocked',
      principalId: input.principalId,
      operationId: input.operationId,
      channel: input.channel,
      recipientId,
      byteCount,
      effect: allowed ? 'released' : 'withheld',
      ...(reasonCode ? { reasonCode } : {}),
      ...(input.tabRef ? { tabRef: input.tabRef } : {}),
      ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {}),
    });
    return { allowed, ...(reasonCode ? { reasonCode } : {}), recipientId, byteCount };
  }
}
