export type ResolutionErrorKind = 'transient' | 'permanent';

export type ParsedLocator =
  | { kind: 'ref'; ref: string }
  | { kind: 'role'; role: string; name?: string }
  | { kind: 'text'; text: string }
  | { kind: 'css'; selector: string };

const ROLE_NAME_RE = /^([a-z0-9_-]+)\s*\[\s*name\s*=\s*["']([^"']+)["']\s*\]$/i;

/**
 * Parses multi-protocol semantic locators inspired by ego-browser's `element-resolver`:
 * - `@12` or `ref:@12`
 * - `role:button` or `role:button[name="Save"]`
 * - `text:PaymentService`
 * - `css:#field-error-type` or raw CSS selector
 */
export function parseLocator(raw: string): ParsedLocator {
  const trimmed = raw.trim();
  if (/^@\d+$/.test(trimmed)) {
    return { kind: 'ref', ref: trimmed };
  }
  if (trimmed.startsWith('ref:')) {
    return { kind: 'ref', ref: trimmed.slice(4).trim() };
  }
  if (trimmed.startsWith('role:')) {
    const rest = trimmed.slice(5).trim();
    const match = rest.match(ROLE_NAME_RE);
    if (match?.[1]) {
      return { kind: 'role', role: match[1].toLowerCase(), name: match[2] };
    }
    return { kind: 'role', role: rest.toLowerCase() };
  }
  if (trimmed.startsWith('text:')) {
    return { kind: 'text', text: trimmed.slice(5).trim() };
  }
  if (trimmed.startsWith('css:')) {
    return { kind: 'css', selector: trimmed.slice(4).trim() };
  }
  return { kind: 'css', selector: trimmed };
}

/**
 * Classifies extraction/resolution failures into retryable (`transient`) vs. fail-fast (`permanent`).
 * Auth walls, missing anchors, and policy denials are strictly permanent and NEVER retried.
 */
export function classifyExtractionFailure(errorCode?: string): ResolutionErrorKind {
  if (
    errorCode === 'ASYNC_LOADING_INCOMPLETE' ||
    errorCode === 'TRANSIENT_RENDER_PENDING'
  ) {
    return 'transient';
  }
  return 'permanent';
}

export async function waitForStableExtraction<T>(
  fn: () => Promise<T>,
  options: {
    maxAttempts?: number;
    intervalMs?: number;
    shouldRetry: (result: T) => boolean;
  },
): Promise<{ result: T; attempts: number }> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const intervalMs = Math.max(0, options.intervalMs ?? 250);

  let attempts = 0;
  let lastResult!: T;

  while (attempts < maxAttempts) {
    attempts += 1;
    lastResult = await fn();
    if (!options.shouldRetry(lastResult) || attempts >= maxAttempts) {
      return { result: lastResult, attempts };
    }
    if (intervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }

  return { result: lastResult, attempts };
}

/**
 * Builds an Isolated World read-only script resolving `role:`, `text:`, or `css:` locators
 * while skipping hidden, secret, navigation, and form-input elements.
 */
export function buildDomLocatorScript(locator: ParsedLocator): string {
  const serialized = JSON.stringify(locator);
  return `(() => {
    const loc = ${serialized};
    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'INPUT', 'TEXTAREA', 'SELECT', 'NAV']);

    function isExcluded(el) {
      if (!el || el.nodeType !== 1) return true;
      if (SKIP_TAGS.has(el.tagName)) return true;
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
      if (el.hasAttribute('data-secret') || el.hasAttribute('data-sensitive') || el.hasAttribute('data-masked')) {
        return true;
      }
      const st = window.getComputedStyle(el);
      return st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0' || st.fontSize === '0px';
    }

    function accessibleName(el) {
      return (
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.textContent ||
        ''
      ).replace(/\\s+/g, ' ').trim();
    }

    function implicitRole(el) {
      const explicit = (el.getAttribute('role') || '').toLowerCase();
      if (explicit) return explicit;
      const tag = el.tagName;
      if (tag === 'BUTTON') return 'button';
      if (tag === 'A' && el.hasAttribute('href')) return 'link';
      if (tag === 'MAIN') return 'main';
      if (tag === 'ARTICLE') return 'article';
      if (tag === 'DIALOG') return 'dialog';
      if (/^H[1-6]$/.test(tag)) return 'heading';
      return '';
    }

    if (loc.kind === 'ref') {
      return { found: false, reason: 'REF_REQUIRES_REGISTRY' };
    }

    let matchEl = null;
    if (loc.kind === 'css') {
      try {
        const nodes = Array.from(document.querySelectorAll(loc.selector));
        matchEl = nodes.find((el) => !isExcluded(el)) || null;
      } catch (_e) {
        return { found: false, reason: 'INVALID_SELECTOR' };
      }
    } else if (loc.kind === 'role') {
      const all = Array.from(document.querySelectorAll('*'));
      const needle = (loc.name || '').toLowerCase();
      matchEl =
        all.find((el) => {
          if (isExcluded(el)) return false;
          if (implicitRole(el) !== loc.role) return false;
          if (!needle) return true;
          return accessibleName(el).toLowerCase().includes(needle);
        }) || null;
    } else if (loc.kind === 'text') {
      const needle = (loc.text || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      if (needle) {
        const all = Array.from(document.querySelectorAll('*'));
        let bestLen = Infinity;
        for (const el of all) {
          if (isExcluded(el)) continue;
          const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
          if (txt.toLowerCase().includes(needle) && txt.length < bestLen) {
            bestLen = txt.length;
            matchEl = el;
          }
        }
      }
    }

    if (!matchEl) {
      return { found: false, reason: 'NOT_FOUND' };
    }

    return {
      found: true,
      tag: matchEl.tagName.toLowerCase(),
      role: implicitRole(matchEl),
      text: accessibleName(matchEl).slice(0, 1200),
    };
  })()`;
}
