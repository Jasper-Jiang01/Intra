import { Window } from 'happy-dom';
import { describe, expect, it, vi } from 'vitest';
import {
  buildDomClickRefScript,
  buildDomFillRefScript,
  buildDomObservationScript,
  OfflineFixtureBrowserEngine,
  type ObservationRegion,
} from '@intra/browser-engine';
import { IntraMcpServer } from '@intra/mcp';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway } from '@intra/permissions';
import { LocalIpcServer, TaskService } from '@intra/runtime';

function fixture() {
  const win = new Window({ url: 'https://ops.test/work' });
  const { document } = win;
  document.body.innerHTML = `
    <button>Outside</button><pre>PRIVATE_OUTSIDE</pre>
    <main><p>Record A</p>
      <form><input placeholder="Notes"><button type="button">Delete</button></form>
      <div role="dialog"><button type="button">Next</button></div>
    </main>`;
  const rect = new win.DOMRect(10, 10, 40, 20);
  for (const el of document.querySelectorAll('main,form,[role=dialog]')) {
    Object.defineProperty(el, 'getClientRects', { value: () => [rect] });
  }
  const capture = (region: ObservationRegion) => win.eval(buildDomObservationScript(region));
  return { win, document, capture, rect };
}

describe('Regional isolated-world observations', () => {
  it('keeps global refs and locks, filters body, rejects missing or ambiguous regions', () => {
    const { win, document, capture, rect } = fixture();
    const main = capture('main');
    expect(main.visibleText).toContain('Record A');
    expect(main.visibleText).not.toContain('PRIVATE_OUTSIDE');
    expect(main.refs.map((r: {ref: string}) => r.ref)).toEqual(['@2', '@3', '@4']);
    expect(capture('form').refs).toMatchObject([{ ref: '@2' }, { ref: '@3', locked: true }]);
    expect(capture('dialog').refs).toMatchObject([{ ref: '@4', name: 'Next' }]);
    const extra = document.createElement('main');
    Object.defineProperty(extra, 'getClientRects', { value: () => [rect] });
    document.body.append(extra);
    expect(capture('main')).toBeNull();
    document.querySelector('form')!.remove();
    expect(capture('form')).toBeNull();
    win.close();
  });

  it('filters viewport controls and excludes text with any off-screen lines', () => {
    const { win, document, capture, rect } = fixture();
    const other = new win.DOMRect(1, win.innerHeight + 20, 40, 20);
    Object.defineProperty(document.querySelector('input'), 'getBoundingClientRect', { value: () => rect });
    Object.defineProperty(win.Range.prototype, 'getClientRects', {
      value(this: Range) { return this.startContainer.nodeValue === 'Record A' ? [rect] : [rect, other]; },
    });
    const snap = capture('viewport');
    expect(snap.refs).toMatchObject([{ ref: '@2' }]);
    expect(snap.visibleText).toBe('Record A');
    win.close();
  });

  it('does not click or fill a replacement with the same position and label', () => {
    const { win, document, capture } = fixture();
    const snap = capture('main');
    expect(capture('main').nodeTokens).toEqual(snap.nodeTokens);
    for (const sel of ['input', '[role=dialog] button']) {
      const node = document.querySelector(sel)!;
      node.replaceWith(node.cloneNode(true));
    }
    const clicked = vi.fn();
    document.querySelector('[role=dialog] button')!.addEventListener('click', clicked);
    const stale = { ok: false, error: 'STALE_REF_FINGERPRINT_MISMATCH' };
    expect(win.eval(buildDomClickRefScript(4, 'Agent', { region: 'main', nodeToken: snap.nodeTokens['@4'] }))).toEqual(stale);
    expect(win.eval(buildDomFillRefScript(2, 'unsafe', 'Agent', { region: 'main', nodeToken: snap.nodeTokens['@2'] }))).toEqual(stale);
    expect(clicked).not.toHaveBeenCalled();
    expect(document.querySelector('input')!.value).toBe('');
    win.close();
  });
});

async function setup(content: boolean) {
  const engine = new OfflineFixtureBrowserEngine();
  const { win, capture, document } = fixture();
  const tabId = 'work';
  const url = 'https://ops.test/work';
  engine.registerPage({ sourceId: tabId, url, html: '<main>Record A</main>', documentVersion: '1' });
  vi.spyOn(engine, 'observePage').mockImplementation(async (id, region = 'full') => ({
    tabId: id, region, stateFingerprint: 'document', sanitizedUrl: url, ...capture(region),
  }));
  const server = new LocalIpcServer({
    service: new TaskService({
      browserEngine: engine, permissions: new PermissionGateway(), modelAdapter: new FixtureModelAdapter(),
    }),
    socketPath: '/tmp/intra-observation-unused.sock',
    requireAuthToken: true,
  });
  const { broker } = server;
  const req = await broker.requestPairing({ clientLabel: 'Agent' });
  const result = broker.confirmPairing(req.pairingId, true, undefined, {
    scopes: content ? ['read_airlock', 'browser_actions', 'page_content'] : ['read_airlock', 'browser_actions'],
  });
  expect(broker.assignClientTab(result.clientId!, tabId)).toBe(true);
  const mcp = new IntraMcpServer({
    sendRawLine: line => server.handleRawJsonLine(line),
    authToken: result.token!, agentLabel: 'Agent',
  });
  const observe = async (args: Record<string, unknown>) => {
    const response = await mcp.handleJsonRpcMessage({
      jsonrpc: '2.0', id: 'observe', method: 'tools/call',
      params: { name: 'intra_observe_page', arguments: args },
    });
    const res = response?.result as { content: Array<{ text: string }> };
    return JSON.parse(res.content[0]!.text);
  };
  const grant = broker.authorizeTabAction(result.clientId!, tabId);
  return { observe, document, engine, win, registry: grant.refs, broker, clientId: result.clientId! };
}

describe('MCP observation deltas', () => {
  it.each([false, true])('compares only the previous regional snapshot, content=%s', async content => {
    const { observe, document, win, registry } = await setup(content);
    const region = 'main';
    const before = await observe({ region });
    expect(before.region).toBe(region);
    expect(before.nodeTokens).toBeUndefined();
    const unchanged = await observe({ region, sinceFingerprint: before.stateFingerprint });
    expect(unchanged).toMatchObject({ visibleText: '', refs: [], delta: { added: [], removed: [], changed: [] } });
    expect(unchanged.delta.textChanged).toBe(content ? false : undefined);
    document.querySelector('p')!.textContent = 'PRIVATE_UPDATE';
    document.querySelector('input')!.setAttribute('placeholder', 'New label');
    document.querySelector('main')!.append(document.createElement('button'));
    const next = await observe({ region, sinceFingerprint: before.stateFingerprint });
    expect(next.delta).toMatchObject({ changed: ['@2'], added: ['@5'], removed: [] });
    expect(next.refs.map((r: { ref: string }) => r.ref)).toEqual(['@2', '@5']);
    expect(next.delta.textChanged).toBe(content ? true : undefined);
    expect(JSON.stringify(next).includes('PRIVATE_UPDATE')).toBe(content);
    expect(JSON.stringify(registry.getSnapshot('work'))).not.toContain('PRIVATE_UPDATE');
    expect(registry.resolveRef('work', '@1', next.stateFingerprint)).toMatchObject({ code: 'REF_NOT_FOUND' });
    expect(registry.resolveRef('work', '@3', next.stateFingerprint)).toMatchObject({ code: 'REF_LOCKED_HUMAN_ONLY' });
    expect(registry.resolveRef('work', '@4', next.stateFingerprint).ok).toBe(true);
    expect(registry.resolveRef('work', '@4', before.stateFingerprint).ok).toBe(false);
    document.querySelector('main')!.lastElementChild!.remove();
    expect((await observe({ region, sinceFingerprint: next.stateFingerprint })).delta.removed).toEqual(['@5']);
    win.close();
  });

  it('refreshes the fingerprint on text-only changes and burns the baseline on a scope downgrade', async () => {
    const { observe, document, broker, clientId, registry, win } = await setup(true);
    const before = await observe({});
    document.querySelector('p')!.textContent = 'Just text changed';
    const next = await observe({ sinceFingerprint: before.stateFingerprint });
    expect(next.stateFingerprint).not.toBe(before.stateFingerprint);
    expect(next.refs).toEqual([]);
    expect(next.delta.textChanged).toBe(true);
    expect(next.visibleText).toContain('Just text changed');
    broker.updatePairedClientScopes(clientId, ['browser_actions']);
    expect(registry.getSnapshot('work')).toBeUndefined();
    expect(JSON.stringify(await observe({ sinceFingerprint: next.stateFingerprint }))).toContain('STALE_OBSERVATION');
    broker.updatePairedClientScopes(clientId, ['browser_actions', 'page_content']);
    expect((await observe({})).stateFingerprint).not.toBe(next.stateFingerprint);
    win.close();
  });

  it('compares sanitized labels before reporting structure-only edits', async () => {
    const { observe, document, win } = await setup(false);
    const input = document.querySelector('input')!;
    const prefix = 'A'.repeat(42);
    input.setAttribute('placeholder', prefix + 'CONFIDENTIAL1');
    const before = await observe({});
    input.setAttribute('placeholder', prefix + 'CONFIDENTIAL2');
    const next = await observe({ sinceFingerprint: before.stateFingerprint });
    expect(next.refs).toEqual([]);
    expect(next.delta.changed).toEqual([]);
    expect(JSON.stringify(next)).not.toContain('CONFIDENTIAL');
    win.close();
  });

  it('rejects malformed input, stale, cross-region and changed-identity observations', async () => {
    const { observe, engine, win, registry } = await setup(true);
    const { stateFingerprint: sinceFingerprint } = await observe({});
    for (const [args, code] of [
      [{ region: 'main', sinceFingerprint }, 'STALE_OBSERVATION'],
      [{ sinceFingerprint: 'stale' }, 'STALE_OBSERVATION'],
      [{ region: 'form', handoffTask: 'draft' }, 'INVALID_ARGUMENT'],
      [{ region: 'body' }, 'INVALID_ARGUMENT'],
      [{ sinceFingerprint: 1 }, 'INVALID_ARGUMENT'],
    ] as const) {
      expect(JSON.stringify(await observe(args))).toContain(code);
    }
    vi.spyOn(engine, 'getTaskIdentity').mockResolvedValue('new-tenant');
    expect(JSON.stringify(await observe({ sinceFingerprint }))).toContain('SOURCE_STATE_CHANGED');
    expect(registry.getSnapshot('work')).toBeUndefined();
    win.close();
  });
});
