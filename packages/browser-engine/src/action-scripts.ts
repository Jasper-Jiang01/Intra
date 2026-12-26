import { SHARED_SHADOW_DOM_REF_HELPERS_JS, type RefBinding } from './page-ref-registry.ts';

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

  function normalizeActorKey(actor) {
    return String(actor || 'intra_ai').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'intra_ai';
  }

  function getCursorRuntimeState() {
    if (!window.__intraCursorState) {
      window.__intraCursorState = {
        actors: {},
        rafIds: {},
        collapseTimers: {},
        highlightTimers: {},
        lastActiveKey: null,
        manualFocusKey: null,
      };
    }
    return window.__intraCursorState;
  }

  function prefersReducedMotion() {
    try {
      return Boolean(
        window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      );
    } catch (_e) {
      return false;
    }
  }

  function findRefElement(refNumber) {
    const entries = collectInteractiveEntries(document, false, [], new Set());
    const item = entries[refNumber - 1];
    return item ? item.el : null;
  }

  function ensureCursorLayer() {
    if (!document.body) return null;
    // Remove legacy detached top-right badge if any remained
    const legacyBadge = document.getElementById('intra-agent-action-badge');
    if (legacyBadge && legacyBadge.parentNode) legacyBadge.parentNode.removeChild(legacyBadge);

    let root = document.getElementById('intra-agent-cursor-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'intra-agent-cursor-root';
      // Cursor labels must not enter page observations or change their fingerprint.
      root.setAttribute('aria-hidden', 'true');
      Object.assign(root.style, {
        position: 'fixed',
        inset: '0',
        pointerEvents: 'none',
        zIndex: '2147483647',
        overflow: 'hidden',
      });
      document.body.appendChild(root);
    }

    let highlightLayer = document.getElementById('intra-agent-highlight-layer');
    if (!highlightLayer) {
      highlightLayer = document.createElement('div');
      highlightLayer.id = 'intra-agent-highlight-layer';
      Object.assign(highlightLayer.style, {
        position: 'fixed',
        inset: '0',
        pointerEvents: 'none',
      });
      root.appendChild(highlightLayer);
    }

    let streakSvg = document.getElementById('intra-agent-streak-svg');
    if (!streakSvg) {
      streakSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      streakSvg.id = 'intra-agent-streak-svg';
      streakSvg.setAttribute('aria-hidden', 'true');
      Object.assign(streakSvg.style, {
        position: 'fixed',
        inset: '0',
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        overflow: 'visible',
      });
      root.appendChild(streakSvg);
    }

    return { root, highlightLayer, streakSvg };
  }

  function setCursorVisualStatus(cursorEl, status) {
    const statusDot = cursorEl.querySelector('[data-intra-cursor-status]');
    if (!statusDot) return;
    statusDot.setAttribute('data-status', status);
    if (status === 'working') {
      statusDot.innerHTML =
        '<span style="display:block;width:6px;height:6px;border-radius:999px;background:#ffffff;opacity:0.95;"></span>';
    } else if (status === 'done') {
      statusDot.innerHTML =
        '<svg width="8" height="8" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M1.8 5.2L4.1 7.5L8.2 2.6" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    } else {
      statusDot.innerHTML =
        '<span style="display:block;width:6px;height:6px;border-radius:999px;background:#fde68a;"></span>';
    }
  }

  function applyCursorFocus(focusKey) {
    const root = document.getElementById('intra-agent-cursor-root');
    if (!root) return;
    const state = getCursorRuntimeState();
    const targetKey = focusKey || state.manualFocusKey || state.lastActiveKey;
    const cursors = root.querySelectorAll('[data-intra-cursor]');
    cursors.forEach((el) => {
      const k = el.getAttribute('data-intra-cursor');
      const isActive = !targetKey || k === targetKey;
      el.style.opacity = isActive ? '1' : state.manualFocusKey ? '0.25' : '0.36';
      el.style.filter = isActive ? 'none' : state.manualFocusKey ? 'saturate(0.45)' : 'saturate(0.65)';
      el.style.zIndex = isActive ? (state.manualFocusKey ? '30' : '20') : '10';
      const inner = el.querySelector('[data-intra-cursor-inner]');
      if (inner) {
        inner.style.transform = state.manualFocusKey && k === targetKey ? 'scale(1.06)' : 'scale(1)';
      }
      if (targetKey && k !== targetKey) {
        setCursorVisualStatus(el, 'done');
      }
    });

    const highlights = root.querySelectorAll('[data-intra-highlight]');
    highlights.forEach((hl) => {
      const k = hl.getAttribute('data-intra-highlight');
      hl.style.opacity = !targetKey || k === targetKey ? '1' : '0.22';
    });
  }

  function ensureActorCursor(actor, color) {
    const layer = ensureCursorLayer();
    if (!layer) return null;
    const { root } = layer;
    const key = normalizeActorKey(actor);
    const accent = color || '#0070D6';

    let cursor = root.querySelector('[data-intra-cursor="' + key + '"]');
    if (!cursor) {
      cursor = document.createElement('div');
      cursor.setAttribute('data-intra-cursor', key);
      const startX = Math.max(40, Math.round((window.innerWidth || 800) * 0.72));
      const startY = 72;
      Object.assign(cursor.style, {
        position: 'fixed',
        top: '0',
        left: '0',
        pointerEvents: 'none',
        willChange: 'transform, opacity',
        opacity: '0',
        transition: 'opacity 180ms ease, filter 180ms ease',
        transform: 'translate3d(' + startX + 'px, ' + startY + 'px, 0)',
        zIndex: '20',
      });
      cursor.innerHTML =
        '<div data-intra-cursor-inner="1" style="display:flex;align-items:flex-start;gap:2px;transform-origin:2px 2px;transition:transform 180ms cubic-bezier(0.22,1,0.36,1);">' +
        '<svg data-intra-cursor-arrow="1" width="18" height="20" viewBox="0 0 18 20" fill="none" aria-hidden="true" style="filter:drop-shadow(0 2px 5px rgba(0,0,0,0.28));flex-shrink:0;">' +
        '<path d="M2 1.8L15.4 10.6L9.1 11.9L6.4 17.8L2 1.8Z" fill="' + accent + '" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/>' +
        '</svg>' +
        '<span data-intra-cursor-pill="1" style="display:inline-flex;align-items:center;gap:4px;margin-top:11px;margin-left:-3px;padding:2px 8px 2px 6px;border-radius:999px;font-size:11px;font-weight:600;line-height:15px;white-space:nowrap;color:#ffffff;background:' + accent + ';border:1px solid rgba(255,255,255,0.88);font-family:-apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 4px 12px rgba(0,0,0,0.2);">' +
        '<span data-intra-cursor-status="1" data-status="working" style="display:inline-flex;align-items:center;justify-content:center;width:10px;height:10px;flex-shrink:0;"></span>' +
        '<span data-intra-cursor-name="1"></span>' +
        '<span data-intra-cursor-action="1" style="display:inline-block;max-width:0;opacity:0;overflow:hidden;white-space:nowrap;font-weight:500;margin-left:0;transition:max-width 220ms cubic-bezier(0.22,1,0.36,1),opacity 180ms ease,margin-left 220ms ease;"></span>' +
        '</span>' +
        '</div>';
      root.appendChild(cursor);
    }

    // Move legacy aliases onto the currently active cursor for clean single-cursor compatibility
    const prevLegacyCursor = document.getElementById('intra-agent-cursor');
    if (prevLegacyCursor && prevLegacyCursor !== cursor) prevLegacyCursor.removeAttribute('id');
    cursor.id = 'intra-agent-cursor';
    const prevLegacyLabel = document.getElementById('intra-agent-cursor-label');
    if (prevLegacyLabel) prevLegacyLabel.removeAttribute('id');
    const nameEl = cursor.querySelector('[data-intra-cursor-name]');
    if (nameEl) {
      nameEl.id = 'intra-agent-cursor-label';
      nameEl.textContent = actor || 'Intra AI';
    }

    const arrowPath = cursor.querySelector('[data-intra-cursor-arrow] path');
    if (arrowPath) arrowPath.setAttribute('fill', accent);
    const pillEl = cursor.querySelector('[data-intra-cursor-pill]');
    if (pillEl) pillEl.style.background = accent;

    return { key, cursor, layer };
  }

  function drawCurvedStreak(streakSvg, x0, y0, cx, cy, x1, y1, color) {
    if (!streakSvg || prefersReducedMotion()) return;
    const dist = Math.hypot(x1 - x0, y1 - y0);
    if (dist < 14) return;
    const ns = 'http://www.w3.org/2000/svg';
    const pathEl = document.createElementNS(ns, 'path');
    pathEl.setAttribute('d', 'M' + x0.toFixed(1) + ' ' + y0.toFixed(1) + ' Q' + cx.toFixed(1) + ' ' + cy.toFixed(1) + ' ' + x1.toFixed(1) + ' ' + y1.toFixed(1));
    pathEl.setAttribute('fill', 'none');
    pathEl.setAttribute('stroke', color);
    pathEl.setAttribute('stroke-width', '2.5');
    pathEl.setAttribute('stroke-linecap', 'round');
    pathEl.style.opacity = '0.42';
    pathEl.style.transition = 'opacity 360ms ease';
    streakSvg.appendChild(pathEl);
    setTimeout(() => {
      pathEl.style.opacity = '0';
    }, 110);
    setTimeout(() => {
      if (pathEl.parentNode) pathEl.parentNode.removeChild(pathEl);
    }, 520);
  }

  function glideCursorTo(x, y, actor, color, withRipple, actionText) {
    const ensured = ensureActorCursor(actor, color);
    if (!ensured) return;
    const { key, cursor, layer } = ensured;
    const state = getCursorRuntimeState();
    const accent = color || '#0070D6';

    const tx = Math.max(8, Math.min((window.innerWidth || 1200) - 24, Math.round(x)));
    const ty = Math.max(8, Math.min((window.innerHeight || 800) - 24, Math.round(y)));

    const prev = state.actors[key];
    const x0 = prev ? prev.x : Math.max(24, Math.min((window.innerWidth || 800) - 36, tx + 96));
    const y0 = prev ? prev.y : Math.max(24, ty - 68);

    // Cancel prior motion for this actor
    if (state.rafIds[key] && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(state.rafIds[key]);
      delete state.rafIds[key];
    }

    // Update active state & sideways-expanding action drawer
    state.lastActiveKey = key;
    state.actors[key] = { x: tx, y: ty, color: accent };
    setCursorVisualStatus(cursor, 'working');

    const actionEl = cursor.querySelector('[data-intra-cursor-action]');
    if (actionEl) {
      if (actionText) {
        actionEl.textContent = '· ' + actionText;
        actionEl.style.maxWidth = '180px';
        actionEl.style.opacity = '0.94';
        actionEl.style.marginLeft = '4px';
      } else {
        actionEl.style.maxWidth = '0';
        actionEl.style.opacity = '0';
        actionEl.style.marginLeft = '0';
      }
    }

    if (state.collapseTimers[key]) {
      clearTimeout(state.collapseTimers[key]);
    }
    state.collapseTimers[key] = setTimeout(() => {
      if (actionEl) {
        actionEl.style.maxWidth = '0';
        actionEl.style.opacity = '0';
        actionEl.style.marginLeft = '0';
      }
      setCursorVisualStatus(cursor, 'done');
    }, 1600);

    applyCursorFocus(state.manualFocusKey || key);

    // Subtle quadratic Bezier control point perpendicular to straight vector
    const dx = tx - x0;
    const dy = ty - y0;
    const dist = Math.hypot(dx, dy) || 1;
    const bend = Math.min(48, Math.max(12, dist * 0.18));
    const nx = -dy / dist;
    const ny = dx / dist;
    const cx = Math.max(12, Math.min((window.innerWidth || 1200) - 24, (x0 + tx) / 2 + nx * bend));
    const cy = Math.max(12, Math.min((window.innerHeight || 800) - 24, (y0 + ty) / 2 + ny * bend));

    const finishAtTarget = () => {
      cursor.style.opacity = state.manualFocusKey && state.manualFocusKey !== key ? '0.25' : '1';
      cursor.style.transform = 'translate3d(' + tx + 'px, ' + ty + 'px, 0)';
      if (cursor.dataset) {
        cursor.dataset.x = String(tx);
        cursor.dataset.y = String(ty);
      }
    };

    if (prefersReducedMotion() || typeof window.requestAnimationFrame !== 'function' || dist < 4) {
      finishAtTarget();
    } else {
      drawCurvedStreak(layer.streakSvg, x0, y0, cx, cy, tx, ty, accent);
      const duration = Math.min(360, Math.max(220, dist * 0.45));
      const start = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      cursor.style.opacity = state.manualFocusKey && state.manualFocusKey !== key ? '0.25' : '1';

      const step = (nowTs) => {
        const nowVal = nowTs || Date.now();
        const rawT = Math.min(1, Math.max(0, (nowVal - start) / duration));
        // Gentle ease-out-back overshoot settle
        const c1 = 1.05;
        const c3 = c1 + 1;
        const e = 1 + c3 * Math.pow(rawT - 1, 3) + c1 * Math.pow(rawT - 1, 2);
        const clampedT = Math.max(0, e);
        const inv = 1 - Math.min(1, rawT);
        const bx = inv * inv * x0 + 2 * inv * Math.min(1, rawT) * cx + Math.min(1, rawT) * Math.min(1, rawT) * tx;
        const by = inv * inv * y0 + 2 * inv * Math.min(1, rawT) * cy + Math.min(1, rawT) * Math.min(1, rawT) * ty;
        const ox = rawT > 0.72 ? (bx + (clampedT - Math.min(1, rawT)) * (dx / dist) * 18) : bx;
        const oy = rawT > 0.72 ? (by + (clampedT - Math.min(1, rawT)) * (dy / dist) * 18) : by;
        cursor.style.transform = 'translate3d(' + Math.round(ox) + 'px, ' + Math.round(oy) + 'px, 0)';
        if (rawT < 1) {
          state.rafIds[key] = window.requestAnimationFrame(step);
        } else {
          delete state.rafIds[key];
          finishAtTarget();
        }
      };
      state.rafIds[key] = window.requestAnimationFrame(step);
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
      layer.root.appendChild(ripple);
      if (!prefersReducedMotion() && typeof ripple.animate === 'function') {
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

  function highlightElementOverlay(el, actor, color) {
    const layer = ensureCursorLayer();
    if (!layer || !el || typeof el.getBoundingClientRect !== 'function') return;
    // Resolve the cursor and highlight against the final viewport coordinates.
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' });
    }
    const r = el.getBoundingClientRect();
    const key = normalizeActorKey(actor);
    const accent = color || '#0070D6';
    const state = getCursorRuntimeState();

    let box = layer.highlightLayer.querySelector('[data-intra-highlight="' + key + '"]');
    if (!box) {
      box = document.createElement('div');
      box.setAttribute('data-intra-highlight', key);
      Object.assign(box.style, {
        position: 'fixed',
        pointerEvents: 'none',
        borderRadius: '6px',
        boxSizing: 'border-box',
        transition: 'opacity 220ms ease, top 180ms ease, left 180ms ease, width 180ms ease, height 180ms ease',
      });
      layer.highlightLayer.appendChild(box);
    }

    const pad = 4;
    const width = Math.max(24, Math.round(r.width + pad * 2));
    const height = Math.max(18, Math.round(r.height + pad * 2));
    Object.assign(box.style, {
      left: Math.round(r.left - pad) + 'px',
      top: Math.round(r.top - pad) + 'px',
      width: width + 'px',
      height: height + 'px',
      border: '2px solid ' + accent,
      background: 'rgba(0, 112, 214, 0.06)',
      boxShadow: '0 0 0 3px rgba(255, 255, 255, 0.65)',
      opacity: state.manualFocusKey && state.manualFocusKey !== key ? '0.22' : '1',
    });

    if (state.highlightTimers[key]) {
      clearTimeout(state.highlightTimers[key]);
    }
    state.highlightTimers[key] = setTimeout(() => {
      box.style.opacity = '0';
      setTimeout(() => {
        if (box.parentNode && box.style.opacity === '0') box.parentNode.removeChild(box);
      }, 240);
    }, 1800);
  }
`;

/**
 * Scrolls an element into view, draws an independent overlay highlight box,
 * and glides the brand-colored virtual cursor along a curved path onto it BEFORE the
 * click/fill action fires so humans can follow every action visually.
 */
function nodeTokenCheck(binding?: RefBinding): string {
  return binding === undefined ? '' :
    `if (!target || refToken(target, false) !== ${JSON.stringify(binding.nodeToken)} ||
         !getRegionFilter(${JSON.stringify(binding.region)})?.(target)) {
      return { ok: false, error: 'STALE_REF_FINGERPRINT_MISMATCH' };
    }`;
}

// A probe only reads layout. Dispatch repeats the same checks synchronously
// against the last stable rectangle, after revalidating the bound node.
const ACTIONABILITY = `
  function actionable(target, filling, expected) {
    if (!target?.isConnected || isHidden(target)) return { error: 'CONTROL_HIDDEN' };
    if (target.matches(':disabled')) return { error: 'CONTROL_DISABLED' };
    for (let el = target; el; el = getParentAcrossShadow(el)) {
      if (el.inert || el.getAttribute('aria-disabled') === 'true') return { error: 'CONTROL_DISABLED' };
    }
    if (filling && (target.readOnly || target.getAttribute('aria-readonly') === 'true' ||
        (target.tagName === 'INPUT' && /^(file|hidden|button|radio|checkbox|reset|image)$/i.test(target.type)))) {
      return { error: 'NOT_EDITABLE' };
    }
    const r = target.getBoundingClientRect();
    const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right);
    const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
    if (right <= left || bottom <= top) return { error: 'CONTROL_HIDDEN' };
    const x = (left + right) / 2, y = (top + bottom) / 2;
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const deeper = hit.shadowRoot.elementFromPoint(x, y);
      if (!deeper || deeper === hit) break;
      hit = deeper;
    }
    while (hit && hit !== target) hit = getParentAcrossShadow(hit);
    if (!hit) return { error: 'CONTROL_OBSCURED' };
    const rect = [r.x, r.y, r.width, r.height].map(n => Math.round(n * 4)).join(',');
    return expected && expected !== rect ? { error: 'CONTROL_MOVING' } : { ok: true, rect };
  }
`;

export function buildDomActionabilityScript(refNumber: number, filling: boolean, binding?: RefBinding): string {
  return `(() => {
    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}
    ${ACTIONABILITY}
    const target = findRefElement(${JSON.stringify(refNumber)});
    ${nodeTokenCheck(binding)}
    return actionable(target, ${filling});
  })()`;
}

function dispatchGuard(rect: string | undefined, filling: boolean): string {
  return rect === undefined ? '' : `
    ${ACTIONABILITY}
    const checked = actionable(target, ${filling}, ${JSON.stringify(rect)});
    if (!checked.ok) return checked;
  `;
}

export function buildDomPreviewRefCursorScript(
  refNumber: number,
  actorLabel = 'Intra AI',
  mode: 'click' | 'fill' = 'click',
  binding?: RefBinding,
): string {
  const num = JSON.stringify(refNumber);
  const actor = JSON.stringify(actorLabel.slice(0, 32));
  const accent = JSON.stringify(resolveActorAccentColor(actorLabel));
  const actionText = JSON.stringify(mode === 'fill' ? '准备填写 @' : '准备点击 @');
  const isFill = JSON.stringify(mode === 'fill');
  return `(() => {
    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}
    const target = findRefElement(${num});
    ${nodeTokenCheck(binding)}
    if (!target) return { ok: false, error: 'REF_NOT_FOUND' };
    const tag = target.tagName;
    const inputType = tag === 'INPUT' ? (target.getAttribute('type') || 'text').toLowerCase() : '';
    const isSecret = target.hasAttribute('data-secret') || target.hasAttribute('data-sensitive') || target.hasAttribute('data-masked');
    const role = (target.getAttribute('role') || '').toLowerCase();
    const label = getLabel(target);
    if (inputType === 'password' || isSecret) return { ok: false, error: 'REF_LOCKED_SECRET' };
    if (isSubmitControl(target)) return { ok: false, error: 'REF_LOCKED_DESTRUCTIVE' };
    if (${isFill}) {
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
        return { ok: false, error: 'NOT_FILLABLE' };
      }
    } else {
      if (isInNav(target) || role === 'navigation') return { ok: false, error: 'REF_LOCKED_NAV' };
      if (DESTRUCTIVE_RE.test(label)) {
        return { ok: false, error: 'REF_LOCKED_DESTRUCTIVE' };
      }
    }
    highlightElementOverlay(target, ${actor}, ${accent});
    const pt = resolveElementPoint(target);
    glideCursorTo(pt.x, pt.y, ${actor}, ${accent}, false, ${actionText} + ${num});
    return { ok: true };
  })()`;
}

export function buildDomClickRefScript(refNumber: number, actorLabel = 'Intra AI', binding?: RefBinding, rect?: string): string {
  const num = JSON.stringify(refNumber);
  const actor = JSON.stringify(actorLabel.slice(0, 32));
  const accent = JSON.stringify(resolveActorAccentColor(actorLabel));
  return `(() => {
    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}
    const target = findRefElement(${num});
    ${nodeTokenCheck(binding)}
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
    if (isSubmitControl(target) || DESTRUCTIVE_RE.test(label)) {
      return { ok: false, error: 'REF_LOCKED_DESTRUCTIVE' };
    }
    highlightElementOverlay(target, ${actor}, ${accent});
    const pt = resolveElementPoint(target);
    glideCursorTo(pt.x, pt.y, ${actor}, ${accent}, true, '正在点击 @' + ${num});
    ${dispatchGuard(rect, false)}
    const effect = () => JSON.stringify([location.href, target.checked, target.open,
      target.closest('details')?.open, ...['aria-expanded', 'aria-pressed', 'aria-checked', 'aria-selected']
        .map(name => target.getAttribute(name))]);
    const before = effect();
    target.click();
    const result = { ok: true, label: label || ('@' + ${num}) };
    ${rect === undefined ? '' : `
      return new Promise(resolve => setTimeout(() => resolve({
        ...result, confirmed: effect() !== before,
      }), 180));
    `}
    return result;
  })()`;
}

export function buildDomFillRefScript(
  refNumber: number,
  value: string,
  actorLabel = 'Intra AI',
  binding?: RefBinding,
  rect?: string,
): string {
  const num = JSON.stringify(refNumber);
  const val = JSON.stringify(value);
  const actor = JSON.stringify(actorLabel.slice(0, 32));
  const accent = JSON.stringify(resolveActorAccentColor(actorLabel));
  return `(() => {
    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}
    const target = findRefElement(${num});
    ${nodeTokenCheck(binding)}
    if (!target) {
      return { ok: false, error: 'REF_NOT_FOUND' };
    }
    const tag = target.tagName;
    const inputType = tag === 'INPUT' ? (target.getAttribute('type') || 'text').toLowerCase() : '';
    const isSecret = target.hasAttribute('data-secret') || target.hasAttribute('data-sensitive') || target.hasAttribute('data-masked');
    if (inputType === 'password' || isSecret) {
      return { ok: false, error: 'REF_LOCKED_SECRET' };
    }
    if (isSubmitControl(target)) return { ok: false, error: 'REF_LOCKED_DESTRUCTIVE' };
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
      return { ok: false, error: 'NOT_FILLABLE' };
    }
    highlightElementOverlay(target, ${actor}, ${accent});
    const pt = resolveElementPoint(target);
    glideCursorTo(pt.x, pt.y, ${actor}, ${accent}, true, '草稿填写 @' + ${num});
    ${dispatchGuard(rect, true)}
    // Draft events still fire on background documents without redirecting keyboard input.
    if (document.hasFocus()) target.focus();
    // Focus handlers may replace or lock the field.
    ${nodeTokenCheck(binding)}
    if (target.type === 'password' || target.matches('[data-secret],[data-sensitive],[data-masked]') ||
        isSubmitControl(target)) return { ok: false, error: 'REF_LOCKED_HUMAN_ONLY' };
    ${rect === undefined ? '' : 'if (!actionable(target, true, checked.rect).ok) return { ok: false, error: "NOT_EDITABLE" };'}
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
    const result = { ok: true, label: getLabel(target) || ('@' + ${num}) };
    ${rect === undefined ? '' : `
      return new Promise(resolve => setTimeout(() => resolve({
        ...result, confirmed: target.isConnected && target.value === ${val},
      }), 180));
    `}
    return result;
  })()`;
}

export function buildDomScrollScript(
  direction: 'down' | 'up' | 'top' | 'bottom',
  amount = 520,
  actorLabel = 'Intra AI',
  animate = true,
): string {
  const dir = JSON.stringify(direction);
  const amt = JSON.stringify(Math.max(120, Math.min(2000, amount)));
  const actor = JSON.stringify(actorLabel.slice(0, 32));
  const accent = JSON.stringify(resolveActorAccentColor(actorLabel));
  const actionLabel = JSON.stringify(
    direction === 'up' || direction === 'top' ? '向上浏览' : '向下浏览',
  );
  return `(() => {
    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}
    // Highlight rectangles are viewport-relative and no longer valid after scrolling.
    const highlights = document.getElementById('intra-agent-highlight-layer');
    if (highlights) {
      highlights.querySelectorAll('[data-intra-highlight]').forEach((box) => box.remove());
    }
    // A detached view can stop producing frames as soon as its action lease
    // ends. 'auto' can still animate if the site has scroll-behavior: smooth.
    const behavior = ${JSON.stringify(animate)} && !prefersReducedMotion() ? 'smooth' : 'instant';
    const root = document.scrollingElement || document.documentElement;
    const startY = window.scrollY;
    const canMove = (${dir} === 'up' || ${dir} === 'top')
      ? startY > 0 : startY < root.scrollHeight - root.clientHeight;
    if (${dir} === 'top') {
      window.scrollTo({ top: 0, behavior });
    } else if (${dir} === 'bottom') {
      window.scrollTo({ top: document.documentElement.scrollHeight || 0, behavior });
    } else if (${dir} === 'up') {
      window.scrollBy({ top: -${amt}, behavior });
    } else {
      window.scrollBy({ top: ${amt}, behavior });
    }
    if (!${JSON.stringify(animate)}) return { ok: true };
    const targetX = Math.round((window.innerWidth || 800) * 0.52);
    const targetY = (${dir} === 'up' || ${dir} === 'top')
      ? Math.round((window.innerHeight || 600) * 0.24)
      : Math.round((window.innerHeight || 600) * 0.72);
    glideCursorTo(targetX, targetY, ${actor}, ${accent}, false, ${actionLabel});
    if (behavior === 'instant' || !canMove) return { ok: true };
    // The next observation must see the settled viewport, not the first animation frame.
    return new Promise((resolve) => {
      const finish = (ok) => {
        clearTimeout(timer);
        document.removeEventListener('scrollend', onEnd);
        resolve({ ok });
      };
      const onEnd = () => {
        if (window.scrollY !== startY) finish(true);
      };
      // A hidden or interrupted view may stop producing scroll events.
      const timer = setTimeout(() => finish(false), 1800);
      document.addEventListener('scrollend', onEnd);
    });
  })()`;
}

/**
 * Focuses one agent's cursor/highlight in the Isolated World while dimming the others.
 * Passing `null` clears the manual focus pin and restores natural focus on the active agent.
 */
export function buildDomFocusAgentCursorScript(actorLabel: string | null): string {
  const targetActor = JSON.stringify(actorLabel);
  return `(() => {
    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}
    const state = getCursorRuntimeState();
    const raw = ${targetActor};
    state.manualFocusKey = raw ? normalizeActorKey(raw) : null;
    applyCursorFocus(state.manualFocusKey);
    return { ok: true, focusedKey: state.manualFocusKey };
  })()`;
}

/**
 * Cleanly cancels active rAF/timers and removes the Isolated World virtual Agent cursor layer
 * when the human takes over, hits Stop/Kill Switch, or clears the session.
 */
export function buildDomClearAgentCursorScript(): string {
  return `(() => {
    const state = window.__intraCursorState;
    if (state) {
      if (state.rafIds && typeof window.cancelAnimationFrame === 'function') {
        for (const id of Object.values(state.rafIds)) {
          window.cancelAnimationFrame(id);
        }
      }
      if (state.collapseTimers) {
        for (const t of Object.values(state.collapseTimers)) {
          clearTimeout(t);
        }
      }
      if (state.highlightTimers) {
        for (const t of Object.values(state.highlightTimers)) {
          clearTimeout(t);
        }
      }
      delete window.__intraCursorState;
    }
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
        isSubmitControl(el) ||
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
