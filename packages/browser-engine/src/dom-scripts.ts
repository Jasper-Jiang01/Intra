/**
 * Read-only in-page DOM visible text extractor & evidence quote highlighter.
 * Executed inside sandboxed WebContentsView via `webContents.executeJavaScript`.
 * Never reads inputs, passwords, cookies, localStorage, or hidden DOM nodes.
 */

export function buildDomCaptureScript(): string {
  return `(() => {
    const SKIP_TAGS = new Set([
      'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS',
      'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON', 'IFRAME'
    ]);
    const BLOCK_TAGS = new Set([
      'P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER',
      'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE'
    ]);

    function isHidden(el) {
      if (!el || el.nodeType !== 1) return false;
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
      const style = window.getComputedStyle(el);
      return style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0';
    }

    const lines = [];

    function extractNode(node) {
      if (!node) return '';
      if (node.nodeType === 3) {
        return (node.nodeValue || '').replace(/[\\t\\r\\n ]+/g, ' ');
      }
      if (node.nodeType !== 1) return '';
      const tag = node.tagName;
      if (SKIP_TAGS.has(tag) || isHidden(node)) return '';

      if (tag === 'BR') return '\\n';

      if (tag === 'TR') {
        const cells = [];
        for (const child of node.children) {
          if ((child.tagName === 'TD' || child.tagName === 'TH') && !isHidden(child)) {
            const cellText = extractNode(child).replace(/\\s+/g, ' ').trim();
            if (cellText) cells.push(cellText);
          }
        }
        return cells.length > 0 ? '\\n' + cells.join(' | ') + '\\n' : '';
      }

      let acc = '';
      for (const child of node.childNodes) {
        acc += extractNode(child);
      }

      if (BLOCK_TAGS.has(tag)) {
        const trimmed = acc.replace(/[ \\t]+/g, ' ').trim();
        return trimmed ? '\\n' + trimmed + '\\n' : '';
      }
      return acc;
    }

    const raw = extractNode(document.body || document.documentElement);
    const visibleText = raw
      .split('\\n')
      .map((line) => line.replace(/[ \\t]+/g, ' ').trim())
      .filter(Boolean)
      .join('\\n');

    return {
      title: (document.title || 'Untitled').trim(),
      visibleText
    };
  })()`;
}

export function buildDomHighlightQuoteScript(exactText: string): string {
  const serialized = JSON.stringify(exactText);
  return `(() => {
    const needle = ${serialized};
    if (!needle) return { found: false };

    // Remove previous Intra highlight markers
    document.querySelectorAll('[data-intra-evidence-ring]').forEach((el) => {
      el.style.outline = '';
      el.style.outlineOffset = '';
      el.style.backgroundColor = '';
      el.removeAttribute('data-intra-evidence-ring');
    });
    const oldBadge = document.getElementById('intra-evidence-floating-badge');
    if (oldBadge) oldBadge.remove();

    const normalizedNeedle = needle.replace(/\\s+/g, ' ').trim();
    // Common snippet probes if quote came from a table row joined with " | "
    const probes = [
      normalizedNeedle,
      ...normalizedNeedle.split(' | ').map((s) => s.trim()).filter((s) => s.length >= 4)
    ];

    let bestEl = null;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let current = walker.nextNode();
    while (current) {
      const tag = current.tagName;
      if (tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'NOSCRIPT') {
        const style = window.getComputedStyle(current);
        if (style.display !== 'none' && style.visibility !== 'hidden') {
          const text = (current.innerText || current.textContent || '').replace(/\\s+/g, ' ').trim();
          for (const probe of probes) {
            if (probe && text.includes(probe)) {
              if (!bestEl || text.length <= ((bestEl.innerText || '').length)) {
                bestEl = current;
              }
              break;
            }
          }
        }
      }
      current = walker.nextNode();
    }

    if (!bestEl) {
      return { found: false };
    }

    bestEl.setAttribute('data-intra-evidence-ring', 'true');
    bestEl.style.outline = '3px solid #0FDC78';
    bestEl.style.outlineOffset = '4px';
    bestEl.style.backgroundColor = 'rgba(15, 220, 120, 0.14)';
    bestEl.scrollIntoView({ behavior: 'smooth', block: 'center' });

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
