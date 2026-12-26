import { buildDomInteractiveRefsScript, SHARED_SHADOW_DOM_REF_HELPERS_JS, type ObservationRegion } from './page-ref-registry.ts';

/**
 * Read-only in-page DOM visible text extractor, credential redactor & evidence quote highlighter.
 * Executed inside sandboxed WebContentsView via `webContents.executeJavaScript`.
 * Never reads inputs, passwords, cookies, localStorage, cross-doc sidebars, or hidden DOM nodes.
 */

export function redactSensitiveText(rawText: string): string {
  if (!rawText) return rawText;
  return (
    rawText
      // 0. Strip zero-width & bidi invisible obfuscation characters
      .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '')
      // 0.1. Multi-line PEM private key blocks
      .replace(
        /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
        '[REDACTED_PRIVATE_KEY]',
      )
      // 0.2. Embedded credentials in URLs & database connection strings
      .replace(
        /\b((?:https?|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?|amqp(?:s)?|ftp):\/\/[^\/\s:@'"]+:)(?!\[REDACTED\])([^\/\s@'"]+)@/gi,
        '$1[REDACTED]@',
      )
      // 1. Authorization & Cookie HTTP headers (supports `:`, `=`, and table pipe ` | ` layouts)
      .replace(
        /\b(Authorization|Proxy-Authorization)\s*(?:[:=]|\|)\s*(?:Bearer\s+|Basic\s+|Token\s+|Digest\s+)?[^\s,;'"|\n]+/gi,
        '$1: [REDACTED]',
      )
      .replace(/\bBearer\s+[A-Za-z0-9._\-~+/=]{8,}\b/g, 'Bearer [REDACTED]')
      .replace(/\bBearer%20(?!\[REDACTED\])[A-Za-z0-9._\-~+/=%]{8,}/gi, 'Bearer%20[REDACTED]')
      .replace(/\b(Cookie|Set-Cookie)\s*(?:[:=]|\|)\s*[^\n]+/gi, '$1: [REDACTED]')
      // 2. Explicit API key / token / secret / CSRF header & table cell assignments
      .replace(
        /\b(X-API-Key|X-Auth-Token|X-Access-Token|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|secret[-_]?key|private[-_]?key|session[-_]?id|csrf(?:[-_]?token)?|password|passwd)\s*(?:[:=]|\|)\s*['"]?[A-Za-z0-9_\-./+=]{6,}['"]?/gi,
        '$1: [REDACTED]',
      )
      // 2.1. JSON-escaped sensitive key-value pairs (e.g., \"password\": \"secret\")
      .replace(
        /\\"(password|passwd|client_secret|clientSecret|access_token|accessToken|refresh_token|refreshToken|id_token|idToken|api_key|apiKey|secret_key|secretKey|private_key|privateKey|authorization|cookie|cardPan|card_number|cardNumber|cvv)\\"\s*:\s*\\"(?!\[REDACTED)[^\\"]+\\"/gi,
        '\\"$1\\": \\"[REDACTED]\\"',
      )
      // 3. Inline URL query tokens (raw & URL-encoded) inside logs / stack traces / breadcrumbs / request tables
      .replace(
        /((?:%3F|%26|[?&]|(?<![A-Za-z0-9_]))(?:token|auth|authz|csrf|access_token|id_token|refresh_token|sso_token|api_key|apikey|key|secret|session|session_id|sid|password|code|ticket|st|sig|signature)(?:=|%3D))(?!\[REDACTED)(?:[^&\s#'"|%]|%(?!26|23|20))+/gi,
        '$1[REDACTED]',
      )
      // 4. High-entropy credential token formats (JWT, GitHub PAT, OpenAI/Anthropic/Stripe/AWS/Slack keys)
      .replace(
        /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
        '[REDACTED_JWT]',
      )
      .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g, '[REDACTED_TOKEN]')
      .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_TOKEN]')
      .replace(
        /\b(?:sk[-_](?:proj[-_]|ant[-_]|live[-_]|test[-_])?[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g,
        '[REDACTED_KEY]',
      )
  );
}

/**
 * Return only explicit identity metadata, never body text or form values. The host
 * combines it with the tab, document and URL before returning a digest to the broker.
 */
export function buildDomTaskIdentityScript(requireAnchor = false): string {
  return `(() => {
    if (!document.body || document.readyState === 'loading' ||
        document.querySelector('input[autocomplete="current-password"], input[autocomplete="one-time-code"], [aria-busy="true"], [data-loading="true"], .skeleton-loading')) {
      return null;
    }
    // Use the observation guard for documents containing mixed draft and password controls.
    if (document.querySelector('input[type="password"]') && ${buildDomCaptureScript()}.authWallDetected) return null;
    const attributes = [
      'data-intra-tenant', 'data-intra-project', 'data-intra-record-id',
      'data-tenant-id', 'data-project-id', 'data-record-id', 'data-workspace-id',
      'data-account-id', 'data-doc-id', 'data-page-id', 'data-order-id', 'data-deployment-id'
    ];
    const labels = [
      '#ctx-tenant', '#ctx-project', '#field-record-id', '[data-intra-field="recordId"]',
      '[data-testid="issue-id"]', '[data-testid="record-id"]'
    ];
    const anchors = [];
    const selectors = attributes.map(name => ['[' + name + ']', name]);
    for (const [selector, attribute] of [...selectors, ...labels.map(name => [name])]) {
      for (const node of document.querySelectorAll(selector)) {
        if (anchors.length >= 64) return null;
        let value = attribute ? node.getAttribute(attribute) : null;
        if (!value) {
          if (node.children.length || node.closest('input, textarea, select, [contenteditable], [data-secret], [data-sensitive], [data-masked]')) return null;
          value = node.textContent;
        }
        if (!value || !value.trim() || value.length > 256) return null;
        anchors.push([selector, value.trim()]);
      }
    }
    if (${requireAnchor} && !anchors.length) {
      const main = document.querySelectorAll('main, [role="main"]');
      if (main.length !== 1 || !main[0].getClientRects().length || !main[0].innerText.trim()) return null;
    }
    return { documentStart: performance.timeOrigin, anchors };
  })()`;
}

export function buildDomCaptureScript(): string {
  return captureScript(false);
}

function captureScript(scoped: boolean): string {
  return `(() => {
    const SKIP_TAGS = new Set([
      'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS',
      'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON', 'NAV'
    ]);
    const BLOCK_TAGS = new Set([
      'P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER',
      'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
      'BLOCKQUOTE', 'PRE', 'DETAILS', 'SUMMARY', 'DL', 'DT', 'DD'
    ]);
    const SIDEBAR_RE = /\\b(doc-sidebar|workspace-sidebar|catalog-tree|side-nav|nav-tree|sidebar-tree|directory-tree)\\b/i;
    const DIFF_GUTTER_RE = /\\b(blob-num|diff-line-num|line-number-gutter|gutter-num)\\b/i;
    const SECRET_MASK_RE = /\\b(secret-value|masked-secret|env-secret-value|credential-secret)\\b/i;

    function getWin(el) {
      return (el && el.ownerDocument && el.ownerDocument.defaultView) || window;
    }

    function isHiddenOrExcluded(el) {
      if (!el || el.nodeType !== 1) return false;
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
      if (el.hasAttribute('data-secret') || el.hasAttribute('data-sensitive') || el.hasAttribute('data-masked')) {
        return true;
      }

      const role = (el.getAttribute('role') || '').toLowerCase();
      if (role === 'navigation' || role === 'tree' || role === 'textbox' || role === 'searchbox') {
        return true;
      }
      if (el.getAttribute('contenteditable') === 'true' && (role === 'textbox' || el.tagName !== 'DIV' || el.hasAttribute('data-editor-input'))) {
        return true;
      }

      const classAndId = [
        typeof el.className === 'string' ? el.className : '',
        el.id || '',
        el.getAttribute('data-testid') || ''
      ].join(' ');

      if (SIDEBAR_RE.test(classAndId) || DIFF_GUTTER_RE.test(classAndId) || SECRET_MASK_RE.test(classAndId)) {
        return true;
      }
      if (el.hasAttribute('data-line-number') && !(el.textContent || '').trim()) {
        return true;
      }

      const win = getWin(el);
      const style = win.getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.opacity === '0' ||
        style.fontSize === '0px' ||
        style.clip === 'rect(0px, 0px, 0px, 0px)' ||
        style.clipPath === 'inset(50%)'
      ) {
        return true;
      }
      if (
        style.color &&
        style.backgroundColor &&
        style.color === style.backgroundColor &&
        style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
        style.backgroundColor !== 'transparent'
      ) {
        return true;
      }
      return false;
    }

    function redactText(text) {
      if (!text) return text;
      return text
        .replace(/[\\u200B-\\u200F\\u202A-\\u202E\\u2060\\uFEFF]/g, '')
        .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
        .replace(/\\b((?:https?|postgres(?:ql)?|mysql|mariadb|mongodb(?:\\+srv)?|redis(?:s)?|amqp(?:s)?|ftp):\\/\\/[^\\/\\s:@'"]+:)(?!\\[REDACTED\\])([^\\/\\s@'"]+)@/gi, '$1[REDACTED]@')
        .replace(/\\b(Authorization|Proxy-Authorization)\\s*(?:[:=]|\\|)\\s*(?:Bearer\\s+|Basic\\s+|Token\\s+|Digest\\s+)?[^\\s,;'"|\\n]+/gi, '$1: [REDACTED]')
        .replace(/\\bBearer\\s+[A-Za-z0-9._\\-~+/=]{8,}\\b/g, 'Bearer [REDACTED]')
        .replace(/\\bBearer%20(?!\\[REDACTED\\])[A-Za-z0-9._\\-~+/=%]{8,}/gi, 'Bearer%20[REDACTED]')
        .replace(/\\b(Cookie|Set-Cookie)\\s*(?:[:=]|\\|)\\s*[^\\n]+/gi, '$1: [REDACTED]')
        .replace(/\\b(X-API-Key|X-Auth-Token|X-Access-Token|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|secret[-_]?key|private[-_]?key|session[-_]?id|csrf(?:[-_]?token)?|password|passwd)\\s*(?:[:=]|\\|)\\s*['"]?[A-Za-z0-9_\\-./+=]{6,}['"]?/gi, '$1: [REDACTED]')
        .replace(/\\\\"(password|passwd|client_secret|clientSecret|access_token|accessToken|refresh_token|refreshToken|id_token|idToken|api_key|apiKey|secret_key|secretKey|private_key|privateKey|authorization|cookie|cardPan|card_number|cardNumber|cvv)\\\\"\\s*:\\s*\\\\"(?!\\[REDACTED)[^\\\\"]+\\\\"/gi, '\\\\"$1\\\\": \\\\"[REDACTED]\\\\"')
        .replace(/((?:%3F|%26|[?&]|(?<![A-Za-z0-9_]))(?:token|auth|authz|csrf|access_token|id_token|refresh_token|sso_token|api_key|apikey|key|secret|session|session_id|sid|password|code|ticket|st|sig|signature)(?:=|%3D))(?!\\[REDACTED)(?:[^&\\s#'"|%]|%(?!26|23|20))+/gi, '$1[REDACTED]')
        .replace(/\\beyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\b/g, '[REDACTED_JWT]')
        .replace(/\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\\b/g, '[REDACTED_TOKEN]')
        .replace(/\\bgithub_pat_[A-Za-z0-9_]{20,}\\b/g, '[REDACTED_TOKEN]')
        .replace(/\\b(?:sk[-_](?:proj[-_]|ant[-_]|live[-_]|test[-_])?[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{12,})\\b/g, '[REDACTED_KEY]');
    }

    function isTableCell(child) {
      if (!child || child.nodeType !== 1) return false;
      const cTag = child.tagName;
      if (cTag === 'TD' || cTag === 'TH') return true;
      const cRole = (child.getAttribute('role') || '').toLowerCase();
      return cRole === 'cell' || cRole === 'gridcell' || cRole === 'columnheader' || cRole === 'rowheader';
    }

    function extractNode(node) {
      if (!node) return '';
      if (node.nodeType === 3) {
        ${scoped ? "if (!includeInRegion(node)) return '';" : ''}
        return (node.nodeValue || '').replace(/[\\t\\r\\n ]+/g, ' ');
      }
      if (node.nodeType !== 1) return '';
      const tag = node.tagName;
      if (SKIP_TAGS.has(tag) || isHiddenOrExcluded(node)) return '';

      if (tag === 'BR') return '\\n';

      // For collapsed <details> without [open], only extract <summary>, skip collapsed body
      if (tag === 'DETAILS' && !node.hasAttribute('open')) {
        const sum = node.querySelector(':scope > summary');
        const sumText = sum ? extractNode(sum).replace(/\\s+/g, ' ').trim() : '';
        return sumText ? '\\n' + sumText + '\\n' : '';
      }

      // Traverse same-origin iframe content
      if (tag === 'IFRAME') {
        ${scoped ? "return '';" : ''}
        try {
          const subDoc = node.contentDocument;
          if (subDoc && subDoc.body && (subDoc.body.innerHTML || '').trim()) {
            const subText = extractNode(subDoc.body).trim();
            return subText ? '\\n' + subText + '\\n' : '';
          }
          const srcdoc = node.getAttribute('srcdoc');
          if (srcdoc && typeof DOMParser !== 'undefined') {
            const parsedDoc = new DOMParser().parseFromString(srcdoc, 'text/html');
            if (parsedDoc && parsedDoc.body) {
              const subText = extractNode(parsedDoc.body).trim();
              return subText ? '\\n' + subText + '\\n' : '';
            }
          }
        } catch (_e) {
          // Cross-origin iframe safely skipped
        }
        return '';
      }

      const role = (node.getAttribute('role') || '').toLowerCase();
      if (tag === 'TR' || role === 'row') {
        const cells = [];
        for (const child of node.children) {
          if (isTableCell(child) && !isHiddenOrExcluded(child)) {
            const cellText = extractNode(child).replace(/\\s+/g, ' ').trim();
            if (cellText) cells.push(cellText);
          }
        }
        if (cells.length > 0) {
          return '\\n' + cells.join(' | ') + '\\n';
        }
      }

      let acc = '';
      if (node.shadowRoot) {
        for (const child of node.shadowRoot.childNodes) {
          acc += extractNode(child);
        }
      }
      for (const child of node.childNodes) {
        acc += extractNode(child);
      }

      if (tag === 'PRE') {
        const rawCode = (${scoped ? 'acc' : "node.textContent || ''"}).replace(/\\r\\n/g, '\\n').trim();
        return rawCode ? '\\n' + rawCode + '\\n' : '';
      }

      if (BLOCK_TAGS.has(tag)) {
        const trimmed = acc.replace(/[ \\t]+/g, ' ').trim();
        return trimmed ? '\\n' + trimmed + '\\n' : '';
      }
      return acc;
    }

    const raw = extractNode(document.body || document.documentElement);
    const visibleText = redactText(
      raw
        .split('\\n')
        .map((line) => line.replace(/[ \\t]+/g, ' ').trim())
        .filter(Boolean)
        .join('\\n')
    );

    const hasVisiblePassword = Array.from(document.querySelectorAll('input[type="password"]')).some(
      (inp) => !isHiddenOrExcluded(inp.parentElement || inp)
    );
    const locHref = (window.location && window.location.href) || '';
    const isAuthUrl = /\\/(sso|login|signin|oauth|auth|2fa|mfa)(\\/|\\?|$)/i.test(locHref);
    const authWallDetected = Boolean(isAuthUrl || (hasVisiblePassword &&
      ${scoped ? buildDomCaptureScript() + '.authWallDetected' : 'visibleText.length < 600'}));

    return {
      title: (document.title || 'Untitled').trim(),
      visibleText,
      authWallDetected
    };
  })()`;
}

/** Select one visible landmark or the viewport. The caller never supplies selectors. */
export function buildDomObservationScript(region: ObservationRegion): string {
  return `(() => {
    ${SHARED_SHADOW_DOM_REF_HELPERS_JS}
    const region = ${JSON.stringify(region)};
    const includeInRegion = getRegionFilter(region);
    if (!includeInRegion) return null;
    const nodeTokens = {};
    const capture = ${captureScript(region !== 'full')};
    const refs = ${buildDomInteractiveRefsScript(true)};
    return { ...capture, refs, nodeTokens };
  })()`;
}

export function buildDomHighlightQuoteScript(exactText: string): string {
  const serialized = JSON.stringify(exactText);
  return `(() => {
    const needle = ${serialized};
    if (!needle) return { found: false };

    function collectRoots(doc) {
      const roots = [];
      if (!doc || !doc.body) return roots;
      roots.push(doc.body);
      const iframes = doc.querySelectorAll('iframe');
      for (const frame of iframes) {
        try {
          if (frame.contentDocument && frame.contentDocument.body) {
            roots.push(...collectRoots(frame.contentDocument));
          }
        } catch (_e) {}
      }
      return roots;
    }

    const roots = collectRoots(document);

    for (const root of roots) {
      root.querySelectorAll('[data-intra-evidence-ring]').forEach((el) => {
        el.style.outline = '';
        el.style.outlineOffset = '';
        el.style.backgroundColor = '';
        el.removeAttribute('data-intra-evidence-ring');
      });
    }
    const oldBadge = document.getElementById('intra-evidence-floating-badge');
    if (oldBadge) oldBadge.remove();

    const normalizedNeedle = needle.replace(/\\s+/g, ' ').trim();
    const probes = [
      normalizedNeedle,
      ...normalizedNeedle.split(' | ').map((s) => s.trim()).filter((s) => s.length >= 4)
    ];

    let bestEl = null;
    for (const root of roots) {
      const win = (root.ownerDocument && root.ownerDocument.defaultView) || window;
      const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      let current = walker.nextNode();
      while (current) {
        const tag = current.tagName;
        if (tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'NOSCRIPT' && tag !== 'NAV') {
          const style = win.getComputedStyle(current);
          if (style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0') {
            const text = (current.innerText || current.textContent || '').replace(/\\s+/g, ' ').trim();
            for (const probe of probes) {
              if (probe && text.includes(probe)) {
                if (!bestEl || text.length <= ((bestEl.innerText || bestEl.textContent || '').length)) {
                  bestEl = current;
                }
                break;
              }
            }
          }
        }
        current = walker.nextNode();
      }
    }

    if (!bestEl) {
      return { found: false };
    }

    bestEl.setAttribute('data-intra-evidence-ring', 'true');
    bestEl.style.outline = '3px solid #0FDC78';
    bestEl.style.outlineOffset = '4px';
    bestEl.style.backgroundColor = 'rgba(15, 220, 120, 0.14)';
    if (typeof bestEl.scrollIntoView === 'function') {
      bestEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    const badge = document.createElement('div');
    badge.id = 'intra-evidence-floating-badge';
    badge.textContent = '✦ Intra 证据原文已定位';
    Object.assign(badge.style, {
      position: 'fixed',
      bottom: '18px',
      right: '18px',
      zIndex: '2147483647',
      background: '#004D26',
      color: '#E5FFF2',
      border: '1px solid #0FDC78',
      padding: '8px 14px',
      borderRadius: '999px',
      fontSize: '13px',
      fontWeight: '600',
      fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif',
      boxShadow: '0 10px 24px rgba(0,0,0,0.2)'
    });
    document.body.appendChild(badge);
    setTimeout(() => {
      if (badge.parentNode) badge.remove();
    }, 4500);

    return { found: true };
  })()`;
}

/**
 * Builds the in-page visual Airlock overlay script executed in Electron's Isolated World.
 * Outlines included extraction targets in emerald dashed borders and excluded chrome/secrets
 * in subtle red dashed overlays so human reviewers can verify isolation boundaries at a glance.
 */
export function buildDomAirlockOverlayScript(options: {
  mode: 'auto' | 'landmark' | 'clear';
  fieldSelectors?: string[];
  agentLabel?: string;
}): string {
  const mode = JSON.stringify(options.mode);
  const agentLabel = JSON.stringify((options.agentLabel ?? 'External Agent').slice(0, 32));
  const selectors = JSON.stringify(
    options.fieldSelectors ?? [
      '[data-intra-field]',
      '.exception-type',
      '.exception-message',
      '[data-testid="stacktrace-section"]',
      '[data-testid="tags-section"]',
    ],
  );

  return `(() => {
    const mode = ${mode};
    const agentLabel = ${agentLabel};
    const fieldSelectors = ${selectors};

    const oldStyle = document.getElementById('intra-airlock-overlay-style');
    if (oldStyle) oldStyle.remove();
    const oldBadge = document.getElementById('intra-airlock-scan-badge');
    if (oldBadge) oldBadge.remove();
    document.querySelectorAll('[data-intra-airlock-zone]').forEach((el) => {
      el.removeAttribute('data-intra-airlock-zone');
    });

    if (mode === 'clear') {
      return { includedCount: 0, excludedCount: 0 };
    }

    const style = document.createElement('style');
    style.id = 'intra-airlock-overlay-style';
    style.textContent =
      '@keyframes intraAirlockPulse { 0%, 100% { outline-color: rgba(16, 185, 129, 0.95); background-color: rgba(16, 185, 129, 0.08); } 50% { outline-color: rgba(16, 185, 129, 0.45); background-color: rgba(16, 185, 129, 0.03); } }' +
      '[data-intra-airlock-zone="include"] { outline: 2px dashed #10b981 !important; outline-offset: 2px !important; background-color: rgba(16, 185, 129, 0.07) !important; animation: intraAirlockPulse 2.2s ease-in-out infinite !important; }' +
      '[data-intra-airlock-zone="exclude"] { outline: 1.5px dashed rgba(239, 68, 68, 0.65) !important; outline-offset: 1px !important; background-color: rgba(239, 68, 68, 0.05) !important; }';
    (document.head || document.documentElement).appendChild(style);

    const excludeSelector =
      'nav, aside, [role="navigation"], [role="tree"], .doc-sidebar, .workspace-sidebar, .catalog-tree, input, textarea, [data-testid="request-section"], [data-secret], [data-sensitive]';
    let excludedCount = 0;
    document.querySelectorAll(excludeSelector).forEach((el) => {
      if (el && el.nodeType === 1) {
        el.setAttribute('data-intra-airlock-zone', 'exclude');
        excludedCount += 1;
      }
    });

    let includedCount = 0;
    if (mode === 'landmark') {
      const candidates = Array.from(
        document.querySelectorAll('main, [role="main"], [role="dialog"], article')
      ).filter((el) => el.getAttribute('data-intra-airlock-zone') !== 'exclude');
      const topRoots = candidates.filter(
        (el) => !candidates.some((other) => other !== el && other.contains(el))
      );
      for (const el of topRoots) {
        el.setAttribute('data-intra-airlock-zone', 'include');
        includedCount += 1;
      }
    } else {
      const seen = new Set();
      for (const sel of fieldSelectors) {
        try {
          document.querySelectorAll(sel).forEach((el) => {
            if (!el || seen.has(el) || el.getAttribute('data-intra-airlock-zone') === 'exclude') {
              return;
            }
            seen.add(el);
            el.setAttribute('data-intra-airlock-zone', 'include');
            includedCount += 1;
          });
        } catch (_e) {}
      }
    }

    if (document.body) {
      const badge = document.createElement('div');
      badge.id = 'intra-airlock-scan-badge';
      badge.textContent = '✦ ' + agentLabel + ' 正在查看此页 · 绿框为可见范围，红框已保护';
      Object.assign(badge.style, {
        position: 'fixed',
        top: '12px',
        right: '14px',
        zIndex: '2147483647',
        pointerEvents: 'none',
        background: '#052e16',
        color: '#dcfce7',
        border: '1px solid #10b981',
        padding: '6px 12px',
        borderRadius: '999px',
        fontSize: '12px',
        fontWeight: '600',
        fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif',
        boxShadow: '0 8px 20px rgba(0, 0, 0, 0.18)',
      });
      document.body.appendChild(badge);
    }

    return { includedCount, excludedCount };
  })()`;
}
