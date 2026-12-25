export type RefLockReason =
  | 'destructive_or_submit'
  | 'password_or_secret'
  | 'navigation_chrome';

export interface InteractiveRefEntry {
  ref: string; // "@1", "@2", ...
  role: string;
  name: string;
  tag: string;
  inputType?: string;
  locked: boolean;
  lockReason?: RefLockReason;
}

export interface PageRefSnapshot {
  tabId: string;
  sanitizedUrl: string;
  stateFingerprint: string;
  capturedAt: string;
  refs: InteractiveRefEntry[];
}

export type RefResolutionResult =
  | { ok: true; entry: InteractiveRefEntry }
  | {
      ok: false;
      code:
        | 'REF_SNAPSHOT_MISSING'
        | 'STALE_REF_FINGERPRINT_MISMATCH'
        | 'REF_NOT_FOUND'
        | 'REF_LOCKED_HUMAN_ONLY';
      message: string;
      lockReason?: RefLockReason;
    };

const DESTRUCTIVE_OR_SUBMIT_RE =
  /\b(submit|delete|remove|pay|purchase|publish|transfer|confirm|destroy|redeploy)\b|(提交|删除|支付|下单|发布|转账|确认订单|销毁|重新部署)/i;

/**
 * Classifies whether an interactive control must stay strictly human-only (`locked: true`).
 * Prepares Intra v0.2 controlled draft-fill where agents can populate drafts but can NEVER
 * touch passwords, navigation chrome, or irreversible submit/delete/pay buttons.
 */
export function classifyInteractiveRefLock(el: {
  tag: string;
  role: string;
  name: string;
  inputType?: string;
  isSecret?: boolean;
  inNav?: boolean;
}): { locked: boolean; lockReason?: RefLockReason } {
  const inputType = (el.inputType ?? '').toLowerCase();
  if (inputType === 'password' || el.isSecret) {
    return { locked: true, lockReason: 'password_or_secret' };
  }
  if (el.inNav || el.role.toLowerCase() === 'navigation') {
    return { locked: true, lockReason: 'navigation_chrome' };
  }
  if (inputType === 'submit' || DESTRUCTIVE_OR_SUBMIT_RE.test(el.name)) {
    return { locked: true, lockReason: 'destructive_or_submit' };
  }
  return { locked: false };
}

/**
 * Purely in-memory `@N` AXTree page reference registry bound to `stateFingerprint`.
 * Any SPA switch, navigation, or DOM mutation invalidates all prior `@N` references immediately.
 */
export class PageRefRegistry {
  private readonly snapshots = new Map<string, PageRefSnapshot>();

  storeSnapshot(snapshot: PageRefSnapshot): void {
    this.snapshots.set(snapshot.tabId, {
      ...snapshot,
      refs: snapshot.refs.map((r) => ({ ...r })),
    });
  }

  getSnapshot(tabId: string): PageRefSnapshot | undefined {
    const snap = this.snapshots.get(tabId);
    if (!snap) return undefined;
    return {
      ...snap,
      refs: snap.refs.map((r) => ({ ...r })),
    };
  }

  resolveRef(
    tabId: string,
    rawRef: string,
    currentStateFingerprint: string,
  ): RefResolutionResult {
    const snap = this.snapshots.get(tabId);
    if (!snap) {
      return {
        ok: false,
        code: 'REF_SNAPSHOT_MISSING',
        message: 'No interactive snapshot recorded for this tab.',
      };
    }

    if (!currentStateFingerprint || snap.stateFingerprint !== currentStateFingerprint) {
      return {
        ok: false,
        code: 'STALE_REF_FINGERPRINT_MISMATCH',
        message: 'Page state fingerprint changed; prior @N references are invalidated.',
      };
    }

    const normalizedRef = rawRef.startsWith('@') ? rawRef : `@${rawRef}`;
    const entry = snap.refs.find((r) => r.ref === normalizedRef);
    if (!entry) {
      return {
        ok: false,
        code: 'REF_NOT_FOUND',
        message: `Reference ${normalizedRef} not found in current snapshot.`,
      };
    }

    if (entry.locked) {
      return {
        ok: false,
        code: 'REF_LOCKED_HUMAN_ONLY',
        lockReason: entry.lockReason,
        message: `Reference ${normalizedRef} is locked for human-only interaction (${entry.lockReason}).`,
      };
    }

    return { ok: true, entry: { ...entry } };
  }

  invalidateTab(tabId: string): void {
    this.snapshots.delete(tabId);
  }

  clear(): void {
    this.snapshots.clear();
  }
}

/**
 * Builds an Isolated World script collecting visible interactive controls as compact `@N` refs.
 * Never reads password/input values, skips hidden/zero-size nodes, and marks sensitive or
 * destructive actions as `locked: true` inside the returned snapshot.
 */
export function buildDomInteractiveRefsScript(): string {
  return `(() => {
    const INTERACTIVE_SELECTOR =
      'button, a[href], input, textarea, select, [role="button"], [role="textbox"], [role="combobox"], [role="checkbox"], [role="tab"]';
    const DESTRUCTIVE_RE =
      /\\b(submit|delete|remove|pay|purchase|publish|transfer|confirm|destroy|redeploy)\\b|(提交|删除|支付|下单|发布|转账|确认订单|销毁|重新部署)/i;

    function isHidden(el) {
      if (!el || el.nodeType !== 1) return true;
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
      const st = window.getComputedStyle(el);
      return st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0' || st.fontSize === '0px';
    }

    function getRole(el) {
      const explicit = (el.getAttribute('role') || '').toLowerCase();
      if (explicit) return explicit;
      const tag = el.tagName;
      if (tag === 'BUTTON') return 'button';
      if (tag === 'A') return 'link';
      if (tag === 'TEXTAREA') return 'textbox';
      if (tag === 'SELECT') return 'combobox';
      if (tag === 'INPUT') {
        const t = (el.getAttribute('type') || 'text').toLowerCase();
        if (t === 'checkbox') return 'checkbox';
        if (t === 'submit' || t === 'button') return 'button';
        return 'textbox';
      }
      return tag.toLowerCase();
    }

    function getLabel(el) {
      const isFormField = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
      const direct =
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        el.getAttribute('title') ||
        el.getAttribute('name') ||
        (isFormField ? el.getAttribute('id') || '' : el.textContent || '');
      return direct.replace(/\\s+/g, ' ').trim().slice(0, 80);
    }

    const refs = [];
    const nodes = Array.from(document.querySelectorAll(INTERACTIVE_SELECTOR));
    let seq = 0;

    for (const el of nodes) {
      if (isHidden(el)) continue;
      seq += 1;
      const tag = el.tagName.toLowerCase();
      const inputType = el.tagName === 'INPUT' ? (el.getAttribute('type') || 'text').toLowerCase() : undefined;
      const role = getRole(el);
      const name = getLabel(el);
      const isSecret =
        el.hasAttribute('data-secret') ||
        el.hasAttribute('data-sensitive') ||
        el.hasAttribute('data-masked');
      const inNav = Boolean(
        el.closest && el.closest('nav, [role="navigation"], .doc-sidebar, .workspace-sidebar')
      );

      let locked = false;
      let lockReason;
      if (inputType === 'password' || isSecret) {
        locked = true;
        lockReason = 'password_or_secret';
      } else if (inNav || role === 'navigation') {
        locked = true;
        lockReason = 'navigation_chrome';
      } else if (inputType === 'submit' || DESTRUCTIVE_RE.test(name)) {
        locked = true;
        lockReason = 'destructive_or_submit';
      }

      refs.push({
        ref: '@' + seq,
        role,
        name: inputType === 'password' ? '[REDACTED_PASSWORD_FIELD]' : name,
        tag,
        ...(inputType ? { inputType } : {}),
        locked,
        ...(lockReason ? { lockReason } : {}),
      });
    }

    return refs;
  })()`;
}
