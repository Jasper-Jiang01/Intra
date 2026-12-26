import { Window } from 'happy-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDomFillRefScript, buildDomTaskIdentityScript } from '@intra/browser-engine';
import { ElectronTabManager } from './tab-manager.ts';

type OpenPopup = (details: { url: string; disposition?: string }) => { action: string };
const { openers, injections, mutations } = vi.hoisted(() => ({
  openers: [] as OpenPopup[],
  injections: [] as Array<{ world: number; gesture: boolean; scrollScript?: string }>,
  mutations: [] as unknown[],
}));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class Contents extends EventEmitter {
    url = '';
    focused = true;
    isFocused() { return this.focused; }
    navigationHistory = { canGoBack: () => false, canGoForward: () => false };
    setWindowOpenHandler(handler: OpenPopup) { openers.push(handler); }
    setBackgroundThrottling() {}
    isDestroyed() { return false; }
    isLoading() { return false; }
    getURL() { return this.url; }
    getTitle() { return 'Test'; }
    getZoomFactor() { return 1; }
    close() {}
    loadURL(url: string) {
      this.url = url;
      queueMicrotask(() => this.emit('did-stop-loading'));
    }
    async executeJavaScriptInIsolatedWorld(world: number, scripts: { code: string }[], gesture: boolean) {
      const scrollScript = scripts[0]?.code.includes('window.scrollBy(') ? scripts[0].code : undefined;
      injections.push({ world, gesture, scrollScript });
      if (scripts[0]?.code === buildDomTaskIdentityScript()) {
        return { documentStart: 100, anchors: [] };
      }
      // Empty refs for observation, with the same result usable for the action stubs.
      return Object.assign([], { ok: true, rect: '0,0,12,12', confirmed: true, visibleText: '' });
    }
  }
  return {
    WebContentsView: class {
      webContents = new Contents();
      visible = true;
      bounds = { x: 0, y: 0, width: 0, height: 0 };
      setVisible(visible: boolean) { mutations.push(this); this.visible = visible; }
      getVisible() { return this.visible; }
      setBounds(bounds: Electron.Rectangle) { mutations.push(this); this.bounds = bounds; }
      getBounds() { return this.bounds; }
      setBorderRadius() { mutations.push(this); }
    },
    session: {
      fromPartition: () => ({
        setPermissionRequestHandler() {},
        webRequest: { onBeforeSendHeaders() {}, onHeadersReceived() {} },
        cookies: { get: async () => [] },
      }),
    },
  };
});

function makeManager() {
  const children: unknown[] = [];
  const win = {
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => true,
    contentView: {
      children,
      addChildView(view: unknown) { children.push(view); },
      removeChildView(view: unknown) { children.splice(children.indexOf(view), 1); },
    },
  };
  const changes: Array<string | null> = [];
  const manager = new ElectronTabManager(win as unknown as Electron.BrowserWindow, () => {
    changes.push(manager.getActiveTabId());
  });
  return { manager, changes, children, win };
}

describe('Background browser actions and account isolation', () => {
  beforeEach(() => {
    openers.length = 0;
    injections.length = 0;
    mutations.length = 0;
  });

  it('leaves the native foreground view untouched during background task churn', async () => {
    const { manager, children } = makeManager();
    const current = manager.createTab('https://work.test');
    const view = children[0] as Electron.WebContentsView;
    mutations.length = 0;
    const task = manager.createTab('https://task.test', { activate: false });
    manager.acquireTabLease(task.id, 'A');
    await manager.navigateControlled(task.id, 'https://task.test/next');
    openers[1]!({ url: 'https://task.test/popup' });
    manager.releaseTabLease(task.id, 'A');
    manager.activateTab(current.id);
    expect(children).toEqual([view]);
    expect(mutations).not.toContain(view);

    const bounds = { x: 33, y: 99, width: 884, height: 660, visible: true };
    manager.setViewportBounds(bounds);
    expect(view.getBounds()).toMatchObject({ x: 33, y: 99, width: 884, height: 660 });
    expect(mutations.filter((v) => v === view)).toHaveLength(1);
    manager.setViewportBounds({ ...bounds, visible: false });
    expect(view.getVisible()).toBe(false);
    expect(children).toHaveLength(0);
    manager.setViewportBounds(bounds);
    expect(view.getVisible()).toBe(true);
    expect(children).toEqual([view]);
    manager.activateTab(task.id);
    expect(children).toHaveLength(1);
    expect(children).not.toContain(view);
  });

  it('stops on an unresponsive preview and never sends a late click', async () => {
    const { manager, children } = makeManager();
    const tab = manager.createTab('https://work.test');
    const page = (children[0] as Electron.WebContentsView).webContents;
    const run = vi.spyOn(page, 'executeJavaScriptInIsolatedWorld').mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers();
    try {
      const result = manager.clickRef(tab.id, 1);
      await vi.advanceTimersByTimeAsync(1100);
      expect(await result).toEqual({ ok: false, error: 'CONTROL_TIMEOUT' });
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires a stable rectangle and cancels on a grant change before dispatch', async () => {
    const { manager, children } = makeManager();
    const tab = manager.createTab('https://work.test');
    const page = (children[0] as Electron.WebContentsView).webContents;
    const run = vi.spyOn(page, 'executeJavaScriptInIsolatedWorld')
      .mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true, rect: 'a' })
      .mockResolvedValueOnce({ ok: true, rect: 'b' }).mockResolvedValueOnce({ ok: true, rect: 'b' });
    const guard = () => { if (run.mock.calls.length === 4) throw new Error('revoked'); };
    await expect(manager.clickRef(tab.id, 1, 'test', guard)).rejects.toThrow('revoked');
    expect(run).toHaveBeenCalledTimes(4);
    expect(run.mock.calls.every(args => !args[2])).toBe(true);
  });

  it('reserves user gestures for clicks on a still-focused native page', async () => {
    const { manager, children, win } = makeManager();
    const tab = manager.createTab('https://work.test');
    const page = (children[0] as Electron.WebContentsView).webContents;
    await manager.observePage(tab.id);
    await manager.scrollPage(tab.id, 'down');
    await manager.clickRef(tab.id, 1);
    expect(injections.map(({ gesture }) => gesture)).toEqual([false, false, false, false, false, true]);

    injections.length = 0;
    // The user switches apps during the cursor preview, leaving tab selection unchanged.
    const click = manager.clickRef(tab.id, 1);
    win.isFocused = () => false;
    await click;
    openers[0]!({ url: 'https://work.test/popup' });
    expect(manager.getActiveTabId()).toBe(tab.id);
    win.isFocused = () => true;
    vi.spyOn(page, 'isFocused').mockReturnValue(false);
    await manager.clickRef(tab.id, 1);
    expect(injections.every(({ gesture }) => !gesture)).toBe(true);
  });

  it('scrolls detached pages immediately, even with CSS smooth scrolling, and animates after activation', async () => {
    const { manager } = makeManager();
    const foreground = manager.createTab('https://work.test');
    const task = manager.createTab('https://task.test', { activate: false });
    const page = new Window({ url: 'https://task.test' });
    page.document.documentElement.style.scrollBehavior = 'smooth';
    const by = vi.spyOn(page, 'scrollBy').mockImplementation(() => {});
    const to = vi.spyOn(page, 'scrollTo').mockImplementation(() => {});
    const scroll = async (direction: 'down' | 'up' | 'top' | 'bottom') => {
      await manager.scrollPage(task.id, direction, 250);
      page.eval(injections.at(-1)!.scrollScript!);
    };
    try {
      manager.acquireTabLease(task.id, 'A');
      await scroll('down');
      expect(by).toHaveBeenLastCalledWith({ top: 250, behavior: 'instant' });
      await scroll('up');
      expect(by).toHaveBeenLastCalledWith({ top: -250, behavior: 'instant' });
      await scroll('top');
      await scroll('bottom');
      expect(to).toHaveBeenCalledTimes(2);
      for (const [arg] of to.mock.calls) expect(arg).toMatchObject({ behavior: 'instant' });
      manager.releaseTabLease(task.id, 'A');
      expect(manager.getActiveTabId()).toBe(foreground.id);
      manager.activateTab(task.id);
      await scroll('down');
      expect(by).toHaveBeenLastCalledWith({ top: 250, behavior: 'smooth' });
    } finally {
      page.close();
    }
  });

  it('never switches the active tab, even during previews, navigation and lease release', async () => {
    const { manager, changes, children } = makeManager();
    const foreground = manager.createTab('https://work.test');
    const task = manager.createTab('https://task.test', { activate: false });
    manager.acquireTabLease(task.id, 'Task');
    expect(children).toHaveLength(1);
    await manager.observePage(task.id);
    await manager.clickRef(task.id, 1);
    await manager.fillRef(task.id, 1, 'note');
    await manager.scrollPage(task.id, 'down');
    await manager.navigateControlled(task.id, 'https://task.test/next', { allowFile: false });
    manager.releaseTabLease(task.id, 'Task');
    expect(manager.getTabInfo(task.id)?.url).toBe('https://task.test/next');
    expect(new Set(changes)).toEqual(new Set([foreground.id]));
    expect(injections.length).toBeGreaterThan(0);
    expect(injections.every(({ world, gesture }) => world === 9471 && !gesture)).toBe(true);
  });

  it('binds task handoff to live identity markers without capturing edits or body text', async () => {
    const win = new Window({ url: 'https://work.test' });
    win.document.body.innerHTML = `
      <main data-intra-tenant="west" data-intra-record-id="T7">
        <input id="draft"><p>private body</p>
      </main>`;
    await win.happyDOM.waitUntilComplete();
    const read = () => win.eval(buildDomTaskIdentityScript());
    const page = win.document.querySelector('main')!;
    const original = read();
    expect(original).toBeTruthy();
    expect(JSON.stringify(original)).not.toContain('private body');
    win.document.querySelector('input')!.value = 'private draft';
    expect(read()).toEqual(original);
    page.setAttribute('data-intra-tenant', 'east');
    expect(read()).not.toEqual(original);
    page.setAttribute('data-intra-tenant', 'west');
    page.setAttribute('data-intra-record-id', 'T8');
    expect(read()).not.toEqual(original);
    page.setAttribute('aria-busy', 'true');
    expect(read()).toBeNull();
    page.removeAttribute('aria-busy');
    win.document.querySelector('input')!.type = 'password';
    expect(read()).toBeNull();
    win.document.querySelector('p')!.textContent = 'work item '.repeat(100);
    expect(read()).toBeTruthy();
    win.document.querySelector('input')!.setAttribute('autocomplete', 'current-password');
    expect(read()).toBeNull();
    win.close();
  });

  it('checks the document before and after reading identity on an unmarked draft page', async () => {
    const { manager } = makeManager();
    const tab = manager.createTab('https://work.test/draft?token=private');
    const identity = await manager.getTaskIdentity(tab.id);
    expect(identity).toMatch(/^[0-9a-f]{64}$/);
    expect(await manager.getTaskIdentity(tab.id)).toBe(identity);
    const pending = manager.getTaskIdentity(tab.id);
    manager.navigate(tab.id, tab.url);
    expect(await pending).toBeNull();
    expect(await manager.getTaskIdentity(tab.id)).not.toBe(identity);
    manager.navigate(tab.id, 'https://work.test/sso');
    expect(await manager.getTaskIdentity(tab.id)).toBeNull();
    manager.closeTab(tab.id);
    expect(await manager.getTaskIdentity(tab.id)).toBeNull();
  });

  it('keeps background and leased popups in the opener account without granting control', () => {
    const { manager } = makeManager();
    const task = manager.createTab('https://work.test', { partition: 'prod', selected: true });
    const user = manager.createTab('https://work.test', { partition: 'staging' });
    const open = openers[0]!;
    expect(open({ url: 'https://work.test/popup' })).toEqual({ action: 'deny' });
    expect(manager.getActiveTabId()).toBe(user.id);
    manager.activateTab(task.id);
    manager.acquireTabLease(task.id, 'Task');
    open({ url: 'https://work.test/leased' });
    manager.releaseTabLease(task.id, 'Task');
    open({ url: 'https://work.test/background', disposition: 'background-tab' });
    open({ url: 'file:///no-access' });
    expect(manager.getActiveTabId()).toBe(task.id);
    const popups = manager.listTabs().slice(2);
    expect(popups).toHaveLength(3);
    for (const popup of popups) {
      expect(popup.partition).toBe(task.partition);
      expect(popup.leasedByAgents).toEqual([]);
      expect(popup.selectedForTask).toBe(false);
    }
  });

  it('opens manual popups in front, returns to their parent and stays in that account', () => {
    const { manager } = makeManager();
    const parent = manager.createTab('https://work.test', { partition: 'prod' });
    const sibling = manager.createTab('https://work.test/other', { partition: 'prod', activate: false });
    manager.createTab('https://work.test', { partition: 'staging', activate: false });
    openers[0]!({ url: 'https://work.test/popup' });
    const child = manager.listTabs().at(-1)!;
    expect(manager.getActiveTabId()).toBe(child.id);
    manager.closeTab(child.id);
    expect(manager.getActiveTabId()).toBe(parent.id);
    manager.closeTab(parent.id);
    expect(manager.getActiveTabId()).toBe(sibling.id);
    manager.closeTab(sibling.id);
    expect(manager.getTabInfo(manager.getActiveTabId()!)).toMatchObject({
      partition: parent.partition,
      isNewTab: true,
    });
  });

  it('dispatches draft events without focusing an inactive document', () => {
    const win = new Window({ url: 'https://work.test' });
    win.document.body.innerHTML = '<textarea></textarea>';
    const draft = win.document.querySelector('textarea')!;
    const focus = vi.spyOn(draft, 'focus');
    const input = vi.fn();
    draft.addEventListener('input', input);
    vi.spyOn(win.document, 'hasFocus').mockReturnValue(false);
    win.eval(buildDomFillRefScript(1, 'draft'));
    expect(draft.value).toBe('draft');
    expect(input).toHaveBeenCalledOnce();
    expect(focus).not.toHaveBeenCalled();
    win.close();
  });
});
