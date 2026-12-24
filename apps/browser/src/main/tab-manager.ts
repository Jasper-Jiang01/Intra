import { createHash } from 'node:crypto';
import { BrowserWindow, session, WebContentsView } from 'electron';
import {
  buildDomCaptureScript,
  buildDomHighlightQuoteScript,
  locateQuoteInText,
  sanitizeUrl,
  type BrowserEngine,
  type CapturedPage,
  type QuoteMatch,
} from '@intra/browser-engine';
import type { BrowserTabInfo, ViewportBounds } from '../shared/ipc-types.ts';

interface ManagedTab {
  id: string;
  view: WebContentsView;
  title: string;
  url: string;
  docSeq: number;
  selectedForTask: boolean;
}

const BROWSING_PARTITION = 'persist:intra-browsing';

export class ElectronTabManager implements BrowserEngine {
  private readonly win: BrowserWindow;
  private readonly tabs = new Map<string, ManagedTab>();
  private activeTabId: string | null = null;
  private tabSeq = 0;
  private bounds: ViewportBounds = { x: 0, y: 88, width: 1000, height: 640, visible: true };
  private readonly onChange: () => void;
  private sessionConfigured = false;

  constructor(win: BrowserWindow, onChange: () => void) {
    this.win = win;
    this.onChange = onChange;
    this.configureBrowsingSession();
  }

  private configureBrowsingSession(): void {
    if (this.sessionConfigured) return;
    this.sessionConfigured = true;
    const browsingSession = session.fromPartition(BROWSING_PARTITION);

    // Deny sensitive hardware/ambient permissions by default (docs/security-and-permissions.md)
    browsingSession.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(false);
    });
  }

  createTab(initialUrl: string, options?: { selected?: boolean; activate?: boolean; customId?: string }): BrowserTabInfo {
    this.tabSeq += 1;
    const id = options?.customId ?? `tab_${this.tabSeq}`;

    const view = new WebContentsView({
      webPreferences: {
        partition: BROWSING_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });

    const managed: ManagedTab = {
      id,
      view,
      title: '加载中…',
      url: initialUrl,
      docSeq: 1,
      selectedForTask: options?.selected ?? false,
    };
    this.tabs.set(id, managed);

    const wc = view.webContents;

    // Restrict popups: open safe http(s) links as controlled tabs; deny everything else
    wc.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://') || url.startsWith('http://')) {
        this.createTab(url, { activate: true });
      }
      return { action: 'deny' };
    });

    // Block dangerous protocol navigations from remote pages
    wc.on('will-navigate', (event, navUrl) => {
      const allowed =
        navUrl.startsWith('https://') ||
        navUrl.startsWith('http://') ||
        navUrl.startsWith('file://');
      if (!allowed) {
        event.preventDefault();
      }
    });

    wc.on('page-title-updated', (_e, title) => {
      managed.title = title || managed.url;
      this.onChange();
    });

    wc.on('did-start-loading', () => {
      this.onChange();
    });

    wc.on('did-stop-loading', () => {
      managed.url = wc.getURL() || managed.url;
      managed.title = wc.getTitle() || managed.title;
      this.onChange();
    });

    // Increment documentVersion on every navigation so old page read Grants auto-expire (T06)
    wc.on('did-navigate', (_e, navUrl) => {
      if (managed.url && managed.url !== navUrl) {
        managed.docSeq += 1;
      }
      managed.url = navUrl;
      this.onChange();
    });

    void wc.loadURL(this.normalizeUrlOrSearch(initialUrl));

    if (options?.activate !== false) {
      this.activateTab(id);
    } else {
      this.syncLayout();
      this.onChange();
    }

    return this.toTabInfo(managed);
  }

  closeTab(tabId: string): void {
    const managed = this.tabs.get(tabId);
    if (!managed) return;

    this.win.contentView.removeChildView(managed.view);
    managed.view.webContents.close();
    this.tabs.delete(tabId);

    if (this.activeTabId === tabId) {
      const remaining = [...this.tabs.keys()];
      this.activeTabId = remaining.at(-1) ?? null;
    }
    this.syncLayout();
    this.onChange();
  }

  /**
   * Pass `null` when switching to a React-rendered Task Tab or Task Library so WebContentsViews hide cleanly.
   */
  activateTab(tabId: string | null): void {
    if (tabId !== null && !this.tabs.has(tabId)) return;
    this.activeTabId = tabId;
    this.syncLayout();
    this.onChange();
  }

  navigate(tabId: string, urlOrQuery: string): void {
    const managed = this.tabs.get(tabId);
    if (!managed) return;
    const target = this.normalizeUrlOrSearch(urlOrQuery);
    managed.docSeq += 1;
    managed.url = target;
    void managed.view.webContents.loadURL(target);
    this.onChange();
  }

  goBack(tabId: string): void {
    const wc = this.tabs.get(tabId)?.view.webContents;
    if (wc?.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    }
  }

  goForward(tabId: string): void {
    const wc = this.tabs.get(tabId)?.view.webContents;
    if (wc?.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    }
  }

  reload(tabId: string): void {
    const managed = this.tabs.get(tabId);
    if (!managed) return;
    managed.docSeq += 1;
    managed.view.webContents.reload();
    this.onChange();
  }

  toggleSelected(tabId: string): BrowserTabInfo[] {
    const managed = this.tabs.get(tabId);
    if (managed) {
      managed.selectedForTask = !managed.selectedForTask;
      this.onChange();
    }
    return this.listTabs();
  }

  setViewportBounds(bounds: ViewportBounds): void {
    this.bounds = bounds;
    this.syncLayout();
  }

  listTabs(): BrowserTabInfo[] {
    return [...this.tabs.values()].map((t) => this.toTabInfo(t));
  }

  getActiveTabId(): string | null {
    return this.activeTabId;
  }

  getTabInfo(tabId: string): BrowserTabInfo | undefined {
    const t = this.tabs.get(tabId);
    return t ? this.toTabInfo(t) : undefined;
  }

  private syncLayout(): void {
    if (this.win.isDestroyed()) return;
    const children = this.win.contentView.children;

    for (const [id, managed] of this.tabs.entries()) {
      const shouldShow =
        this.bounds.visible &&
        this.activeTabId === id &&
        this.bounds.width > 10 &&
        this.bounds.height > 10;

      if (shouldShow) {
        if (!children.includes(managed.view)) {
          this.win.contentView.addChildView(managed.view);
        }
        managed.view.setBounds({
          x: Math.round(this.bounds.x),
          y: Math.round(this.bounds.y),
          width: Math.round(this.bounds.width),
          height: Math.round(this.bounds.height),
        });
        managed.view.setVisible(true);
      } else {
        managed.view.setVisible(false);
        if (children.includes(managed.view)) {
          this.win.contentView.removeChildView(managed.view);
        }
      }
    }
  }

  private normalizeUrlOrSearch(raw: string): string {
    const trimmed = raw.trim();
    if (
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('file://')
    ) {
      return trimmed;
    }
    if (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(\/.*)?$/.test(trimmed)) {
      return `https://${trimmed}`;
    }
    return `https://www.bing.com/search?q=${encodeURIComponent(trimmed)}`;
  }

  private toTabInfo(managed: ManagedTab): BrowserTabInfo {
    const wc = managed.view.webContents;
    const liveUrl = !wc.isDestroyed() && wc.getURL() ? wc.getURL() : managed.url;
    return {
      id: managed.id,
      title: managed.title,
      url: liveUrl,
      sanitizedUrl: sanitizeUrl(liveUrl),
      documentVersion: `doc_v${managed.docSeq}`,
      isLoading: !wc.isDestroyed() && wc.isLoading(),
      canGoBack: !wc.isDestroyed() && wc.navigationHistory.canGoBack(),
      canGoForward: !wc.isDestroyed() && wc.navigationHistory.canGoForward(),
      selectedForTask: managed.selectedForTask,
    };
  }

  // ===== BrowserEngine implementation =====

  async captureVisibleText(sourceId: string, signal?: AbortSignal): Promise<CapturedPage> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed()) {
      throw new Error(`Tab not found: ${sourceId}`);
    }
    if (signal?.aborted) {
      throw new Error('ABORTED');
    }

    const wc = managed.view.webContents;
    if (wc.isLoading()) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 4000);
        wc.once('did-stop-loading', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    const extracted = (await wc.executeJavaScript(buildDomCaptureScript(), true)) as {
      title: string;
      visibleText: string;
    };

    const info = this.toTabInfo(managed);
    const contentHash = createHash('sha256')
      .update(extracted.visibleText)
      .digest('hex')
      .slice(0, 16);

    return {
      sourceId,
      sanitizedUrl: info.sanitizedUrl,
      title: extracted.title || info.title,
      documentVersion: info.documentVersion,
      visibleText: extracted.visibleText,
      contentHash,
      capturedAt: new Date().toISOString(),
    };
  }

  async findQuote(sourceId: string, exactText: string): Promise<QuoteMatch> {
    const captured = await this.captureVisibleText(sourceId);
    return locateQuoteInText(captured.visibleText, exactText);
  }

  async focusSource(sourceId: string, exactText?: string): Promise<boolean> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed()) return false;

    this.activateTab(sourceId);
    if (exactText) {
      try {
        const res = (await managed.view.webContents.executeJavaScript(
          buildDomHighlightQuoteScript(exactText),
          true,
        )) as { found?: boolean };
        return Boolean(res?.found);
      } catch {
        return false;
      }
    }
    return true;
  }
}
