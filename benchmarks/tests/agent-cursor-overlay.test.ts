import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import {
  buildDomCaptureScript,
  buildDomClearAgentCursorScript,
  buildDomClickRefScript,
  buildDomFillRefScript,
  buildDomFocusAgentCursorScript,
  buildDomPreviewRefCursorScript,
  buildDomScrollScript,
} from '@intra/browser-engine';

function createTestWindow(html: string) {
  const win = new Window({ url: 'https://example.com/workspace' });
  win.document.body.innerHTML = html;
  const run = (code: string) => win.eval(code) as Record<string, unknown>;
  return { win, doc: win.document, run };
}

describe('Clean-Room Multi-Agent Cursor, Curved Trail & Overlay Highlight', () => {
  it('creates independent per-actor cursors with sideways action pills and non-invasive highlight overlays', () => {
    const { doc, run } = createTestWindow(
      '<button id="safe-btn">Next Page</button><textarea id="draft"></textarea>',
    );
    const btn = doc.getElementById('safe-btn') as unknown as HTMLElement;
    const prevOutline = btn.style.outline;
    const before = run(buildDomCaptureScript());

    // 1. Preview cursor for Claude Code on @1
    const previewRes = run(buildDomPreviewRefCursorScript(1, 'Claude Code', 'click'));
    expect(previewRes['ok']).toBe(true);
    const claudeCursor = doc.querySelector('[data-intra-cursor="claude_code"]') as HTMLElement | null;
    expect(claudeCursor).not.toBeNull();
    expect(run(buildDomCaptureScript())).toEqual(before);
    expect(claudeCursor?.querySelector('[data-intra-cursor-action]')?.textContent).toContain(
      '准备点击 @1',
    );
    // Highlight lives in overlay layer, target element inline outline is UNTOUCHED
    expect(doc.querySelector('#intra-agent-highlight-layer [data-intra-highlight="claude_code"]')).not.toBeNull();
    expect(btn.style.outline).toBe(prevOutline);
    // Legacy detached top-right badge must NOT be created
    expect(doc.getElementById('intra-agent-action-badge')).toBeNull();

    // 2. Cursor fills draft @2 — both Claude Code & Cursor coexist on the shared page
    const fillRes = run(buildDomFillRefScript(2, 'Draft note', 'Cursor'));
    expect(fillRes['ok']).toBe(true);
    const cursorEl = doc.querySelector('[data-intra-cursor="cursor"]') as HTMLElement | null;
    expect(cursorEl).not.toBeNull();
    expect(doc.querySelectorAll('[data-intra-cursor]')).toHaveLength(2);
    expect(cursorEl?.querySelector('[data-intra-cursor-action]')?.textContent).toContain(
      '草稿填写 @2',
    );
    // Active alias moves cleanly to the latest working actor
    expect(doc.getElementById('intra-agent-cursor-label')?.textContent).toBe('Cursor');
    // Previous actor dims automatically while new actor is bright
    expect(claudeCursor?.style.opacity).toBe('0.36');
    expect(cursorEl?.style.opacity).toBe('1');

    // 3. Manual focus brings Claude Code forward and dims Cursor
    const focusRes = run(buildDomFocusAgentCursorScript('Claude Code'));
    expect(focusRes['focusedKey']).toBe('claude_code');
    expect(claudeCursor?.style.opacity).toBe('1');
    expect(cursorEl?.style.opacity).toBe('0.25');

    // 4. Clearing manual focus restores natural active state
    const unfocusRes = run(buildDomFocusAgentCursorScript(null));
    expect(unfocusRes['focusedKey']).toBeNull();
    expect(cursorEl?.style.opacity).toBe('1');

    // 5. Scroll renders scroll action label cleanly
    const scrollRes = run(buildDomScrollScript('down', 400, 'Gemini'));
    expect(scrollRes['ok']).toBe(true);
    expect(doc.querySelectorAll('[data-intra-highlight]')).toHaveLength(0);
    const geminiCursor = doc.querySelector('[data-intra-cursor="gemini"]') as HTMLElement | null;
    expect(geminiCursor?.querySelector('[data-intra-cursor-action]')?.textContent).toContain(
      '向下浏览',
    );

    // 6. Clear removes entire overlay root cleanly
    const cleared = run(buildDomClearAgentCursorScript());
    expect(cleared['cleared']).toBe(true);
    expect(doc.getElementById('intra-agent-cursor-root')).toBeNull();
  });

  it('locks form submission by native behavior even when the label is neutral', () => {
    const { run } = createTestWindow(
      '<form><button>Next</button><input type="image" aria-label="Go"><button type="button">Next</button></form>',
    );
    for (const ref of [1, 2]) {
      expect(run(buildDomPreviewRefCursorScript(ref))['error']).toBe('REF_LOCKED_DESTRUCTIVE');
      expect(run(buildDomClickRefScript(ref))['error']).toBe('REF_LOCKED_DESTRUCTIVE');
    }
    expect(run(buildDomPreviewRefCursorScript(3))['ok']).toBe(true);
  });

  it('keeps human-only locks enforced for password, submit, and destructive Delete buttons', () => {
    const { run } = createTestWindow(
      '<input type="password" aria-label="Password" /><button type="submit">Submit</button><button>Delete Account</button>',
    );

    expect(run(buildDomFillRefScript(1, 'secret123', 'Cursor'))['error']).toBe('REF_LOCKED_SECRET');
    expect(run(buildDomClickRefScript(2, 'Cursor'))['error']).toBe('REF_LOCKED_DESTRUCTIVE');
    expect(run(buildDomClickRefScript(3, 'Cursor'))['error']).toBe('REF_LOCKED_DESTRUCTIVE');
  });
});
