import { SHARED_SHADOW_DOM_REF_HELPERS_JS } from './page-ref-registry.ts';

/**
 * Safe, defense-in-depth in-page action scripts designed to execute strictly inside
 * Electron's Isolated World (`worldId = 9471`).
 * Never touches passwords, secrets, nav chrome, or irreversible submit/delete/pay controls.
 * Renders a smooth-gliding, brand-colored virtual Agent cursor + click ripple directly in the
 * Isolated World so humans can follow multi-agent actions live and take over at any moment.
 */

export function resolveActorAccentColor(actorLabel: string): string {
  const n = (actorLabel || '').toLowerCase();
  if (/claude|anthropic/.test(n)) return '#D97757';
  if (/cursor/.test(n)) return '#18181B';
  if (/openai|codex|chatgpt|gpt/.test(n)) return '#10A37F';
  if (/gemini|antigravity/.test(n)) return '#4285F4';
  if (/windsurf|codeium/.test(n)) return '#09B6A2';
  if (/deepseek/.test(n)) return '#4D6BFE';
  if (/copilot|github/.test(n)) return '#24292F';
  return '#0070D6';
}

const SHARED_VISIBLE_INTERACTIVE_PREAMBLE = `
  ${SHARED_SHADOW_DOM_REF_HELPERS_JS}

  function findRefElement(refNumber) {
    const entries = collectInteractiveEntries(document, false, [], new Set());
    const item = entries[refNumber - 1];
    return item ? item.el : null;
  }

  function ensureCursorLayer() {
    if (!document.body) return null;
    let root = document.getElementById('intra-agent-cursor-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'intra-agent-cursor-root';
      Object.assign(root.style, {
        position: 'fixed',
        inset: '0',
        pointerEvents: 'none',
        zIndex: '2147483647',
        overflow: 'hidden',
      });
      document.body.appendChild(root);
    }

    let cursor = document.getElementById('intra-agent-cursor');
    if (!cursor) {
      cursor = document.createElement('div');
      cursor.id = 'intra-agent-cursor';
      Object.assign(cursor.style, {
        position: 'fixed',
        top: '0',
        left: '0',
        display: 'flex',
        alignItems: 'flex-start',
        gap: '3px',
        pointerEvents: 'none',
        willChange: 'transform, opacity',
        transition: 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease',
        opacity: '0',
        transform: 'translate3d(' + Math.max(40, Math.round((window.innerWidth || 800) * 0.72)) + 'px, 72px, 0)',
      });
      cursor.innerHTML =
        '<svg id="intra-agent-cursor-arrow" width="18" height="20" viewBox="0 0 18 20" fill="none" aria-hidden="true" style="filter:drop-shadow(0 2px 5px rgba(0,0,0,0.28));flex-shrink:0;">' +
        '<path d="M2 1.8L15.4 10.6L9.1 11.9L6.4 17.8L2 1.8Z" fill="#0070D6" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/>' +
        '</svg>' +
        '<span id="intra-agent-cursor-label" style="margin-top:11px;margin-left:-3px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;line-height:15px;white-space:nowrap;color:#ffffff;background:#0070D6;border:1px solid rgba(255,255,255,0.85);font-family:-apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 4px 12px rgba(0,0,0,0.2);"></span>';
      root.appendChild(cursor);
    }

    return { root, cursor };
  }

  function glideCursorTo(x, y, actor, color, withRipple) {
    const layer = ensureCursorLayer();
    if (!layer) return;
    const { root, cursor } = layer;
    const accent = color || '#0070D6';
    const arrowPath = cursor.querySelector('#intra-agent-cursor-arrow path');
    if (arrowPath) arrowPath.setAttribute('fill', accent);
    const labelEl = cursor.querySelector('#intra-agent-cursor-label');
    if (labelEl) {
      labelEl.textContent = actor || 'Intra AI';
      labelEl.style.background = accent;
    }

    const tx = Math.max(8, Math.min((window.innerWidth || 1200) - 24, Math.round(x)));
    const ty = Math.max(8, Math.min((window.innerHeight || 800) - 24, Math.round(y)));
    const hadPos = Boolean(cursor.dataset && cursor.dataset.x);

    const commitMove = () => {
      cursor.style.opacity = '1';
      cursor.style.transform = 'translate3d(' + tx + 'px, ' + ty + 'px, 0)';
      if (cursor.dataset) {
        cursor.dataset.x = String(tx);
        cursor.dataset.y = String(ty);
      }
    };

    if (!hadPos && typeof window.requestAnimationFrame === 'function') {
      // Force initial position before first glide so entrance visibly animates
      void cursor.offsetWidth;
      window.requestAnimationFrame(commitMove);
    } else {
      commitMove();
    }

    if (withRipple) {
      const oldRipple = document.getElementById('intra-agent-ripple');
      if (oldRipple) oldRipple.remove();
      const ripple = document.createElement('div');
      ripple.id = 'intra-agent-ripple';
      Object.assign(ripple.style, {
        position: 'fixed',
        top: (ty - 13) + 'px',
        left: (tx - 13) + 'px',
        width: '26px',
        height: '26px',
        borderRadius: '999px',
        border: '2px solid ' + accent,
        pointerEvents: 'none',
        boxSizing: 'border-box',
        opacity: '0.92',
        transform: 'scale(0.55)',
      });
      root.appendChild(ripple);
      if (typeof ripple.animate === 'function') {
        ripple.animate(
          [
            { transform: 'scale(0.45)', opacity: 0.95 },
            { transform: 'scale(1.85)', opacity: 0 },
          ],
          { duration: 440, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
        );
      }
      setTimeout(() => {
        if (ripple.parentNode) ripple.remove();
      }, 460);
    }
  }

  function resolveElementPoint(el) {
    if (el && typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (r && (r.width > 0 || r.height > 0)) {
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }
    return {
      x: Math.round((window.innerWidth || 800) * 0.5),
      y: Math.round((window.innerHeight || 600) * 0.42),
    };
  }

  function flashActionBadge(text, color) {
    const old = document.getElementById('intra-agent-action-badge');
    if (old) old.remove();
    if (!document.body) return;
    const accent = color || '#10b981';
    const badge = document.createElement('div');
    badge.id = 'intra-agent-action-badge';
    const dot = document.createElement('span');
    Object.assign(dot.style, {
      display: 'inline-block',
      width: '7px',
      height: '7px',
      borderRadius: '999px',
      background: accent,
      marginRight: '7px',
      verticalAlign: 'middle',
      flexShrink: '0',
    });
    const label = document.createElement('span');
    label.textContent = text;
    badge.appendChild(dot);
    badge.appendChild(label);
    Object.assign(badge.style, {
      position: 'fixed',
      top: '12px',
      right: '14px',
      zIndex: '2147483647',
      pointerEvents: 'none',
      display: 'inline-flex',
      alignItems: 'center',
      background: '#0f172a',
      color: '#f8fafc',
      border: '1px solid ' + accent,
      padding: '6px 12px',
      borderRadius: '999px',
      fontSize: '12px',
      fontWeight: '600',
      fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif',
      boxShadow: '0 8px 20px rgba(0, 0, 0, 0.22)',
    });
    document.body.appendChild(badge);
    setTimeout(() => {
      if (badge.parentNode) badge.remove();
    }, 1800);
  }

  function highlightElement(el, color) {
    const accent = color || '#10b981';
    const prevOutline = el.style.outline;
    const prevOffset = el.style.outlineOffset;
    const prevBg = el.style.backgroundColor;
    el.style.outline = '2.5px solid ' + accent;
    el.style.outlineOffset = '3px';
    el.style.backgroundColor = 'rgba(16, 185, 129, 0.08)';
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    setTimeout(() => {
      el.style.outline = prevOutline;
      el.style.outlineOffset = prevOffset;
      el.style.backgroundColor = prevBg;
    }, 1800);
  }
`;

/**
 * Smoothly scrolls an element into view, highlights it, and glides the brand-colored
 * virtual cursor onto it BEFORE the click/fill action fires so humans can follow
 * every action visually inside the isolated browser viewport.
 */
export function buildDomPreviewRefCursorScript(
  refNumber: number,
  actorLabel = 'Intra AI',
  mode: 'click' | 'fill' = 'click',
): string {
  const num = JSON.stringify(refNumber);
  const actor = JSON.stringify(actorLabel.slice(0, 32));
  const accent = JSON.stringify(resolveActorAccentColor(actorLabel));
  const actionText = JSON.stringify(mode === 'fill' ? ' 准备填写 @' : ' 准备点击 @');
  const isFill = JSON.stringify(mode === 'fill');
  return `(() => {
    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}
    const target = findRefElement(${num});
    if (!target) return { ok: false, error: 'REF_NOT_FOUND' };
    const tag = target.tagName;
    const inputType = tag === 'INPUT' ? (target.getAttribute('type') || 'text').toLowerCase() : '';
    const isSecret = target.hasAttribute('data-secret') || target.hasAttribute('data-sensitive') || target.hasAttribute('data-masked');
    const role = (target.getAttribute('role') || '').toLowerCase();
    const label = getLabel(target);
    if (inputType === 'password' || isSecret) return { ok: false, error: 'REF_LOCKED_SECRET' };
    if (${isFill}) {
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
        return { ok: false, error: 'NOT_FILLABLE' };
      }
    } else {
      if (isInNav(target) || role === 'navigation') return { ok: false, error: 'REF_LOCKED_NAV' };
      if (inputType === 'submit' || DESTRUCTIVE_RE.test(label)) {
        return { ok: false, error: 'REF_LOCKED_DESTRUCTIVE' };
      }
    }
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    highlightElement(target, ${accent});
    const pt = resolveElementPoint(target);
    glideCursorTo(pt.x, pt.y, ${actor}, ${accent}, false);
    flashActionBadge(${actor} + ${actionText} + ${num}, ${accent});
    return { ok: true };
  })()`;
}

export function buildDomClickRefScript(refNumber: number, actorLabel = 'Intra AI'): string {
  const num = JSON.stringify(refNumber);
  const actor = JSON.stringify(actorLabel.slice(0, 32));
  const accent = JSON.stringify(resolveActorAccentColor(actorLabel));
  return `(() => {
    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}
    const target = findRefElement(${num});
    if (!target) {
      return { ok: false, error: 'REF_NOT_FOUND' };
    }
    const inputType = target.tagName === 'INPUT' ? (target.getAttribute('type') || 'text').toLowerCase() : '';
    const isSecret = target.hasAttribute('data-secret') || target.hasAttribute('data-sensitive') || target.hasAttribute('data-masked');
    const role = (target.getAttribute('role') || '').toLowerCase();
    const label = getLabel(target);
    if (inputType === 'password' || isSecret) {
      return { ok: false, error: 'REF_LOCKED_SECRET' };
    }
    if (isInNav(target) || role === 'navigation') {
      return { ok: false, error: 'REF_LOCKED_NAV' };
    }
    if (inputType === 'submit' || DESTRUCTIVE_RE.test(label)) {
      return { ok: false, error: 'REF_LOCKED_DESTRUCTIVE' };
    }
    highlightElement(target, ${accent});
    const pt = resolveElementPoint(target);
    glideCursorTo(pt.x, pt.y, ${actor}, ${accent}, true);
    flashActionBadge(${actor} + ' 正在点击 @' + ${num}, ${accent});
    target.click();
    return { ok: true, label: label || ('@' + ${num}) };
  })()`;
}

export function buildDomFillRefScript(
  refNumber: number,
  value: string,
  actorLabel = 'Intra AI',
): string {
  const num = JSON.stringify(refNumber);
  const val = JSON.stringify(value);
  const actor = JSON.stringify(actorLabel.slice(0, 32));
  const accent = JSON.stringify(resolveActorAccentColor(actorLabel));
  return `(() => {
    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}
    const target = findRefElement(${num});
    if (!target) {
      return { ok: false, error: 'REF_NOT_FOUND' };
    }
    const tag = target.tagName;
    const inputType = tag === 'INPUT' ? (target.getAttribute('type') || 'text').toLowerCase() : '';
    const isSecret = target.hasAttribute('data-secret') || target.hasAttribute('data-sensitive') || target.hasAttribute('data-masked');
    if (inputType === 'password' || isSecret) {
      return { ok: false, error: 'REF_LOCKED_SECRET' };
    }
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
      return { ok: false, error: 'NOT_FILLABLE' };
    }
    highlightElement(target, ${accent});
    const pt = resolveElementPoint(target);
    glideCursorTo(pt.x, pt.y, ${actor}, ${accent}, true);
    flashActionBadge(${actor} + ' 草稿填写 @' + ${num}, ${accent});
    target.focus();
    const proto = tag === 'TEXTAREA'
      ? window.HTMLTextAreaElement && window.HTMLTextAreaElement.prototype
      : tag === 'SELECT'
        ? window.HTMLSelectElement && window.HTMLSelectElement.prototype
        : window.HTMLInputElement && window.HTMLInputElement.prototype;
    const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) {
      setter.call(target, ${val});
    } else {
      target.value = ${val};
    }
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, label: getLabel(target) || ('@' + ${num}) };
  })()`;
}

export function buildDomScrollScript(
  direction: 'down' | 'up' | 'top' | 'bottom',
  amount = 520,
  actorLabel = 'Intra AI',
): string {
  const dir = JSON.stringify(direction);
  const amt = JSON.stringify(Math.max(120, Math.min(2000, amount)));
  const actor = JSON.stringify(actorLabel.slice(0, 32));
  const accent = JSON.stringify(resolveActorAccentColor(actorLabel));
  return `(() => {
    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}
    if (${dir} === 'top') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (${dir} === 'bottom') {
      window.scrollTo({ top: document.documentElement.scrollHeight || 0, behavior: 'smooth' });
    } else if (${dir} === 'up') {
      window.scrollBy({ top: -${amt}, behavior: 'smooth' });
    } else {
      window.scrollBy({ top: ${amt}, behavior: 'smooth' });
    }
    const targetX = Math.round((window.innerWidth || 800) * 0.52);
    const targetY = (${dir} === 'up' || ${dir} === 'top')
      ? Math.round((window.innerHeight || 600) * 0.24)
      : Math.round((window.innerHeight || 600) * 0.72);
    glideCursorTo(targetX, targetY, ${actor}, ${accent}, false);
    flashActionBadge(${actor} + ' 正在浏览页面', ${accent});
    return { ok: true };
  })()`;
}

/**
 * Cleanly removes the Isolated World virtual Agent cursor layer and action badge
 * when the human takes over, hits Stop/Kill Switch, or clears the session.
 */
export function buildDomClearAgentCursorScript(): string {
  return `(() => {
    const cursorRoot = document.getElementById('intra-agent-cursor-root');
    if (cursorRoot && cursorRoot.parentNode) cursorRoot.parentNode.removeChild(cursorRoot);
    const badge = document.getElementById('intra-agent-action-badge');
    if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
    return { cleared: true };
  })()`;
}

/**
 * Isolated World visual grounding overlay showing exact @1..@N interactive ref tags
 * matching PageRefRegistry 1-to-1 (including open Shadow DOM).
 * Safe refs render with dashed blue outline + @N badge; human-only locked refs
 * (password/secret/submit/delete/pay/navigation) render with solid red outline + lock icon.
 * NEVER reads form values (<input>/<textarea>/<select>.value).
 */
export function buildDomRefOverlayScript(enabled: boolean): string {
  const show = JSON.stringify(Boolean(enabled));
  return `(() => {
    const existing = document.getElementById('intra-ref-overlay-root');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    if (!${show} || !document.body) {
      return { ok: true, safeCount: 0, lockedCount: 0 };
    }

    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}

    const entries = collectInteractiveEntries(document, false, [], new Set());
    const root = document.createElement('div');
    root.id = 'intra-ref-overlay-root';
    Object.assign(root.style, {
      position: 'fixed',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '2147483646',
      overflow: 'hidden',
      fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif',
    });

    let safeCount = 0;
    let lockedCount = 0;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const limit = Math.min(entries.length, 60);

    for (let i = 0; i < limit; i += 1) {
      const item = entries[i];
      const el = item && item.el;
      if (!el || typeof el.getBoundingClientRect !== 'function') continue;
      const r = el.getBoundingClientRect();
      if (!r || r.width < 4 || r.height < 4) continue;
      if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue;

      const tag = el.tagName;
      const inputType = tag === 'INPUT' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
      const isSecret =
        el.hasAttribute('data-secret') ||
        el.hasAttribute('data-sensitive') ||
        el.hasAttribute('data-masked');
      const role = (el.getAttribute('role') || '').toLowerCase();
      const label = getLabel(el);
      const locked =
        inputType === 'password' ||
        isSecret ||
        isInNav(el) ||
        role === 'navigation' ||
        inputType === 'submit' ||
        DESTRUCTIVE_RE.test(label);

      if (locked) lockedCount += 1;
      else safeCount += 1;

      const accent = locked ? '#DC2626' : '#0070D6';
      const box = document.createElement('div');
      Object.assign(box.style, {
        position: 'fixed',
        top: Math.max(0, Math.round(r.top)) + 'px',
        left: Math.max(0, Math.round(r.left)) + 'px',
        width: Math.max(8, Math.round(Math.min(r.width, vw - r.left))) + 'px',
        height: Math.max(8, Math.round(Math.min(r.height, vh - r.top))) + 'px',
        border: (locked ? '1.5px solid ' : '1.5px dashed ') + accent,
        borderRadius: '5px',
        background: locked ? 'rgba(220, 38, 38, 0.06)' : 'rgba(0, 112, 214, 0.05)',
        boxSizing: 'border-box',
        pointerEvents: 'none',
      });

      const badge = document.createElement('span');
      badge.textContent = (locked ? '🔒 @' : '@') + (i + 1);
      const badgeTop = r.top < 18 ? 1 : -17;
      Object.assign(badge.style, {
        position: 'absolute',
        top: badgeTop + 'px',
        left: '0px',
        padding: '0 5px',
        height: '16px',
        lineHeight: '16px',
        borderRadius: '4px',
        background: accent,
        color: '#ffffff',
        fontSize: '10px',
        fontWeight: '700',
        letterSpacing: '0.01em',
        whiteSpace: 'nowrap',
        boxShadow: '0 2px 6px rgba(0, 0, 0, 0.18)',
      });
      box.appendChild(badge);
      root.appendChild(box);
    }

    document.body.appendChild(root);
    return { ok: true, safeCount, lockedCount };
  })()`;
}
