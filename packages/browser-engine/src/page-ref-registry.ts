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
  inShadowDom?: boolean;
}

export const OBSERVATION_REGIONS = ['full', 'viewport', 'main', 'dialog', 'form'] as const;
export type ObservationRegion = (typeof OBSERVATION_REGIONS)[number];

export interface RefBinding {
  nodeToken: string;
  identity?: string;
  region: ObservationRegion;
}

export interface PageRefSnapshot {
  region?: ObservationRegion;
  identity?: string;
  nodeTokens?: Record<string, string>;
  contentGranted?: boolean;
  textDigest?: string;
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
  if (inputType === 'submit' || inputType === 'image' || DESTRUCTIVE_OR_SUBMIT_RE.test(el.name)) {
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
      nodeTokens: snapshot.nodeTokens && { ...snapshot.nodeTokens },
      refs: snapshot.refs.map((r) => ({ ...r })),
    });
  }

  getSnapshot(tabId: string): PageRefSnapshot | undefined {
    const snap = this.snapshots.get(tabId);
    if (!snap) return undefined;
    return {
      ...snap,
      nodeTokens: snap.nodeTokens && { ...snap.nodeTokens },
      refs: snap.refs.map((r) => ({ ...r })),
    };
  }

  actionBinding(tabId: string, ref: string): RefBinding | undefined {
    const snap = this.snapshots.get(tabId);
    const nodeToken = snap?.nodeTokens?.[ref];
    if (!snap || !nodeToken) return;
    return { nodeToken, identity: snap.identity, region: snap.region ?? 'full' };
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
 * Shared Isolated World DOM helpers supporting deterministic DFS across Light DOM
 * and open Shadow DOM boundaries, while strictly guarding form fields against leaking
 * unsaved values or textContent (T38).
 */
export const SHARED_SHADOW_DOM_REF_HELPERS_JS = `
  const INTERACTIVE_SELECTOR =
    'button, a[href], input, textarea, select, [role="button"], [role="textbox"], [role="combobox"], [role="checkbox"], [role="tab"]';
  const DESTRUCTIVE_RE =
    /\\b(submit|delete|remove|pay|purchase|publish|transfer|confirm|destroy|redeploy)\\b|(提交|删除|支付|下单|发布|转账|确认订单|销毁|重新部署)/i;

  function isSubmitControl(el) {
    // A button with no valid type defaults to submit when associated with a form,
    // including a form linked by ID outside the button's ancestor chain.
    if (el.tagName === 'INPUT') return el.type === 'submit' || el.type === 'image';
    return el.tagName === 'BUTTON' && el.type === 'submit' &&
      (!!el.form || (el.getAttribute('type') || '').toLowerCase() === 'submit');
  }

  function getParentAcrossShadow(el) {
    if (!el) return null;
    if (el.parentElement) return el.parentElement;
    const root = typeof el.getRootNode === 'function' ? el.getRootNode() : null;
    return root && root.host ? root.host : null;
  }

  function isHidden(el) {
    if (!el || el.nodeType !== 1) return true;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true') return true;
      const st = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(cur) : null;
      if (st) {
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') {
          return true;
        }
        if (cur === el && st.fontSize === '0px') {
          return true;
        }
      }
      cur = getParentAcrossShadow(cur);
    }
    return false;
  }

  // Shared by capture, cursor preview and final action. Never accept caller selectors.
  function getRegionFilter(region) {
    const selectors = {
      main: 'main, [role="main"]',
      dialog: 'dialog[open], [role="dialog"], [role="alertdialog"]',
      form: 'form, [role="form"]',
    };
    let root;
    if (region !== 'full' && region !== 'viewport') {
      const candidates = Array.from(document.querySelectorAll(selectors[region]))
        .filter(el => !isHidden(el) && el.getClientRects().length);
      if (candidates.length !== 1) return null;
      root = candidates[0];
    }
    return function includeInRegion(node) {
      if (region === 'full') return true;
      if (root) {
        for (let cur = node; cur; cur = getParentAcrossShadow(cur)) {
          if (cur === root) return true;
        }
        return false;
      }
      const intersects = rect => rect.width > 0 && rect.height > 0 &&
        rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
      if (node.nodeType !== 3) return intersects(node.getBoundingClientRect());
      if (!node.nodeValue.trim()) return false;
      const range = document.createRange();
      range.selectNodeContents(node);
      // Do not include offscreen lines of a long text node on partial intersection.
      const rects = Array.from(range.getClientRects());
      return rects.length > 0 && rects.every(intersects);
    };
  }

  function isInNav(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (
        typeof cur.matches === 'function' &&
        cur.matches('nav, [role="navigation"], .doc-sidebar, .workspace-sidebar')
      ) {
        return true;
      }
      cur = getParentAcrossShadow(cur);
    }
    return false;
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

  // Isolated-world only. Weak keys never keep detached elements alive. Replacements,
  // reparenting and semantic changes all require a fresh observation, even at the same @N.
  function refToken(el, observing) {
    const tokens = window.__intraRefTokens || (window.__intraRefTokens = new WeakMap());
    const previous = tokens.get(el);
    const parent = getParentAcrossShadow(el);
    const key = JSON.stringify([getLabel(el), el.getAttribute('role'), el.getAttribute('type'),
      el.getAttribute('href'), el.getAttribute('name'), el.id, el.disabled]);
    if (previous && previous.parent === parent && previous.key === key) return previous.token;
    if (!observing) return null;
    const randomId = () => crypto.getRandomValues(new Uint32Array(4)).join('-');
    const id = previous && previous.parent === parent ? previous.id : randomId();
    const token = id + ':' + randomId();
    tokens.set(el, { parent, key, token, id });
    return token;
  }

  function collectInteractiveEntries(root, inShadow, out, seen) {
    if (!root) return out;
    const children = root.children || [];
    for (let i = 0; i < children.length; i += 1) {
      const el = children[i];
      if (!el || el.nodeType !== 1) continue;
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') {
        continue;
      }
      if (typeof el.matches === 'function' && el.matches(INTERACTIVE_SELECTOR)) {
        if (!isHidden(el) && !seen.has(el)) {
          seen.add(el);
          out.push({ el, inShadow });
        }
      }
      if (el.shadowRoot) {
        collectInteractiveEntries(el.shadowRoot, true, out, seen);
      }
      collectInteractiveEntries(el, inShadow, out, seen);
    }
    return out;
  }
`;

/**
 * Builds an Isolated World script collecting visible interactive controls as compact `@N` refs.
 * Traverses Light DOM and open Shadow DOM in deterministic DFS order. Never reads password/input
 * values, skips hidden/zero-size nodes, and marks sensitive or destructive actions as `locked: true`.
 */
export function buildDomInteractiveRefsScript(observing = false): string {
  return `(() => {
    ${observing ? '' : SHARED_SHADOW_DOM_REF_HELPERS_JS}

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

    const refs = [];
    const entries = collectInteractiveEntries(document, false, [], new Set());
    let seq = 0;

    for (const item of entries) {
      const el = item.el;
      seq += 1;
      ${observing ? `
      if (!includeInRegion(el)) continue;
      nodeTokens['@' + seq] = refToken(el, true);` : ''}
      const tag = el.tagName.toLowerCase();
      const inputType = el.tagName === 'INPUT' ? (el.getAttribute('type') || 'text').toLowerCase() : undefined;
      const role = getRole(el);
      const name = getLabel(el);
      const isSecret =
        el.hasAttribute('data-secret') ||
        el.hasAttribute('data-sensitive') ||
        el.hasAttribute('data-masked');
      const inNav = isInNav(el);

      let locked = false;
      let lockReason;
      if (inputType === 'password' || isSecret) {
        locked = true;
        lockReason = 'password_or_secret';
      } else if (inNav || role === 'navigation') {
        locked = true;
        lockReason = 'navigation_chrome';
      } else if (isSubmitControl(el) || DESTRUCTIVE_RE.test(name)) {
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
        ...(item.inShadow ? { inShadowDom: true } : {}),
      });
    }

    return refs;
  })()`;
}
