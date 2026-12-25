/**
 * Safe, defense-in-depth in-page action scripts designed to execute strictly inside
 * Electron's Isolated World (`worldId = 9471`).
 * Never touches passwords, secrets, or irreversible submit/delete/pay controls,
 * and visibly highlights every action in the viewport so humans can watch & take over.
 */

const SHARED_VISIBLE_INTERACTIVE_PREAMBLE = `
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

  function findRefElement(refNumber) {
    const nodes = Array.from(document.querySelectorAll(INTERACTIVE_SELECTOR));
    let seq = 0;
    for (const el of nodes) {
      if (isHidden(el)) continue;
      seq += 1;
      if (seq === refNumber) return el;
    }
    return null;
  }

  function flashActionBadge(text, color) {
    const old = document.getElementById('intra-agent-action-badge');
    if (old) old.remove();
    if (!document.body) return;
    const badge = document.createElement('div');
    badge.id = 'intra-agent-action-badge';
    badge.textContent = text;
    Object.assign(badge.style, {
      position: 'fixed',
      top: '12px',
      right: '14px',
      zIndex: '2147483647',
      pointerEvents: 'none',
      background: color || '#052e16',
      color: '#ecfdf5',
      border: '1px solid #10b981',
      padding: '6px 12px',
      borderRadius: '999px',
      fontSize: '12px',
      fontWeight: '600',
      fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif',
      boxShadow: '0 8px 20px rgba(0, 0, 0, 0.2)',
    });
    document.body.appendChild(badge);
    setTimeout(() => {
      if (badge.parentNode) badge.remove();
    }, 1800);
  }

  function highlightElement(el) {
    const prevOutline = el.style.outline;
    const prevOffset = el.style.outlineOffset;
    const prevBg = el.style.backgroundColor;
    el.style.outline = '2.5px solid #10b981';
    el.style.outlineOffset = '3px';
    el.style.backgroundColor = 'rgba(16, 185, 129, 0.12)';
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

export function buildDomClickRefScript(refNumber: number, actorLabel = 'Intra AI'): string {
  const num = JSON.stringify(refNumber);
  const actor = JSON.stringify(actorLabel.slice(0, 32));
  return `(() => {
    ${SHARED_VISIBLE_INTERACTIVE_PREAMBLE}
    const target = findRefElement(${num});
    if (!target) {
      return { ok: false, error: 'REF_NOT_FOUND' };
    }
    const inputType = target.tagName === 'INPUT' ? (target.getAttribute('type') || 'text').toLowerCase() : '';
    const isSecret = target.hasAttribute('data-secret') || target.hasAttribute('data-sensitive') || target.hasAttribute('data-masked');
    const label = getLabel(target);
    if (inputType === 'password' || isSecret) {
      return { ok: false, error: 'REF_LOCKED_SECRET' };
    }
    if (inputType === 'submit' || DESTRUCTIVE_RE.test(label)) {
      return { ok: false, error: 'REF_LOCKED_DESTRUCTIVE' };
    }
    highlightElement(target);
    flashActionBadge('✦ ' + ${actor} + ' 正在点击 @' + ${num});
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
    highlightElement(target);
    flashActionBadge('✦ ' + ${actor} + ' 草稿填写 @' + ${num});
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
    flashActionBadge('✦ ' + ${actor} + ' 正在浏览页面');
    return { ok: true };
  })()`;
}
