import { createHash } from 'node:crypto';
import { app, BrowserWindow, clipboard, Menu, session, WebContentsView } from 'electron';
import {
  buildDomAirlockOverlayScript,
  buildDomCaptureScript,
  buildDomClearAgentCursorScript,
  buildDomClickRefScript,
  buildDomErrorExtractScript,
  buildDomFillRefScript,
  buildDomHighlightQuoteScript,
  buildDomInteractiveRefsScript,
  buildDomPreviewRefCursorScript,
  buildDomRefOverlayScript,
  buildDomScrollScript,
  buildDomSemanticLandmarkScript,
  classifyExtractionFailure,
  DEFAULT_ERROR_EXTRACTOR_PROFILE,
  finalizeErrorRecordExtraction,
  finalizeSemanticLandmarkExtraction,
  locateQuoteInText,
  sanitizePayloadValue,
  sanitizeUrl,
  waitForStableExtraction,
  type BrowserEngine,
  type CapturedPage,
  type ControlledTabSummary,
  type ErrorExtractorProfile,
  type ErrorRecordExtractionResult,
  type InteractiveRefEntry,
  type ObservedPageSnapshot,
  type QuoteMatch,
  type RawDomErrorCandidate,
  type RawDomLandmarkCandidate,
} from '@intra/browser-engine';
import type { BrowserTabInfo, FindInPageResult, ViewportBounds } from '../shared/ipc-types.ts';
import { resolveFaviconDataUrl } from './favicon.ts';

export const NEWTAB_URL = 'intra://newtab';

interface ManagedTab {
  id: string;
  view: WebContentsView;
  partition: string;
  title: string;
  url: string;
  faviconUrl?: string;
  faviconRequestSeq: number;
  docSeq: number;
  findRequestId?: number;
  hasAirlockOverlay?: boolean;
  selectedForTask: boolean;
  leasedByAgents: Set<string>;
}

const DEFAULT_BROWSING_PARTITION = 'persist:intra-browsing';
const INTRA_ISOLATED_WORLD_ID = 9471;
const TAINT_HEADER_NAMES = new Set([
  'authorization',
  'cookie',
  'x-api-key',
  'x-auth-token',
  'x-csrf-token',
  'x-access-token',
]);
const MAX_HEADER_TAINTS_PER_TAB = 64;

function normalizePartition(workspace?: string): string {
  if (!workspace) return DEFAULT_BROWSING_PARTITION;
  const trimmed = workspace.trim();
  if (!trimmed) return DEFAULT_BROWSING_PARTITION;
  if (trimmed.startsWith('persist:intra-')) {
    const suffix = trimmed.slice('persist:intra-'.length);
    if (/^[a-z0-9_-]{1,32}$/i.test(suffix)) {
      return `persist:intra-${suffix.toLowerCase()}`;
    }
    return DEFAULT_BROWSING_PARTITION;
  }
  if (/^[a-z0-9_-]{1,32}$/i.test(trimmed)) {
    return `persist:intra-${trimmed.toLowerCase()}`;
  }
  return DEFAULT_BROWSING_PARTITION;
}

export class ElectronTabManager implements BrowserEngine {
  private readonly win: BrowserWindow;
  private readonly tabs = new Map<string, ManagedTab>();
  private readonly headerTaintsByWebContentsId = new Map<number, Set<string>>();
  private activeTabId: string | null = null;
  private tabSeq = 0;
  private bounds: ViewportBounds = { x: 0, y: 88, width: 1000, height: 640, visible: true };
  private readonly onChange: () => void;
  private readonly onFindResult?: (result: FindInPageResult) => void;
  private readonly configuredPartitions = new Set<string>();
  private readonly faviconCache = new Map<string, string>();
  private readonly closedTabs: Array<{ url: string; title: string; partition: string }> = [];

  constructor(
    win: BrowserWindow,
    onChange: () => void,
    onFindResult?: (result: FindInPageResult) => void,
  ) {
    this.win = win;
    this.onChange = onChange;
    this.onFindResult = onFindResult;
    this.configureBrowsingSession(DEFAULT_BROWSING_PARTITION);
  }

  private executeInIsolatedWorld<T>(wc: Electron.WebContents, code: string): Promise<T> {
    return wc.executeJavaScriptInIsolatedWorld(
      INTRA_ISOLATED_WORLD_ID,
      [{ code }],
      true,
    ) as Promise<T>;
  }

  private recordHeaderTaint(webContentsId: number | undefined, rawValue: string): void {
    if (webContentsId === undefined) return;
    const trimmed = rawValue.trim();
    if (trimmed.length < 8) return;
    let bucket = this.headerTaintsByWebContentsId.get(webContentsId);
    if (!bucket) {
      bucket = new Set<string>();
      this.headerTaintsByWebContentsId.set(webContentsId, bucket);
    }
    if (bucket.size >= MAX_HEADER_TAINTS_PER_TAB) {
      const oldest = bucket.values().next().value;
      if (oldest !== undefined) bucket.delete(oldest);
    }
    bucket.add(trimmed);
  }

  private configureBrowsingSession(partition: string): void {
    if (this.configuredPartitions.has(partition)) return;
    this.configuredPartitions.add(partition);
    const browsingSession = session.fromPartition(partition);

    // Deny sensitive hardware/ambient permissions by default
    browsingSession.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(false);
    });

    // Capture active session credentials purely in memory (never written to disk or renderer)
    // so second-pass sanitization and egress checks block non-standard proprietary tokens.
    browsingSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = details.requestHeaders;
      for (const [headerName, headerVal] of Object.entries(headers)) {
        const lower = headerName.toLowerCase();
        if (!TAINT_HEADER_NAMES.has(lower)) continue;
        const val = Array.isArray(headerVal) ? headerVal.join('; ') : String(headerVal ?? '');
        if (!val) continue;

        if (lower === 'cookie') {
          for (const pair of val.split(';')) {
            const eqIdx = pair.indexOf('=');
            if (eqIdx === -1) continue;
            const cookieVal = pair.slice(eqIdx + 1).trim();
            if (cookieVal.length >= 8) {
              this.recordHeaderTaint(details.webContentsId, cookieVal);
            }
          }
        } else if (lower === 'authorization') {
          const stripped = val.replace(/^(?:Bearer|Basic|Token|Digest)\s+/i, '').trim();
          this.recordHeaderTaint(details.webContentsId, stripped);
          if (stripped !== val.trim()) {
            this.recordHeaderTaint(details.webContentsId, val);
          }
        } else {
          this.recordHeaderTaint(details.webContentsId, val);
        }
      }
      callback({ cancel: false });
    });

    // Capture response-side Set-Cookie secrets purely in memory as active session taints.
    browsingSession.webRequest.onHeadersReceived((details, callback) => {
      const responseHeaders = details.responseHeaders;
      if (responseHeaders) {
        for (const [headerName, headerVal] of Object.entries(responseHeaders)) {
          if (headerName.toLowerCase() !== 'set-cookie') continue;
          const values = Array.isArray(headerVal) ? headerVal : [String(headerVal ?? '')];
          for (const rawCookie of values) {
            const eqIdx = rawCookie.indexOf('=');
            if (eqIdx === -1) continue;
            const semiIdx = rawCookie.indexOf(';', eqIdx + 1);
            const cookieVal = (
              semiIdx === -1 ? rawCookie.slice(eqIdx + 1) : rawCookie.slice(eqIdx + 1, semiIdx)
            ).trim();
            if (cookieVal.length >= 8) {
              this.recordHeaderTaint(details.webContentsId, cookieVal);
            }
          }
        }
      }
      callback({ cancel: false });
    });
  }

  createTab(
    initialUrl: string = NEWTAB_URL,
    options?: {
      selected?: boolean;
      activate?: boolean;
      customId?: string;
      title?: string;
      partition?: string;
    },
  ): BrowserTabInfo {
    this.tabSeq += 1;
    const id = options?.customId ?? `tab_${this.tabSeq}`;
    const isStartNewTab = !initialUrl || initialUrl === NEWTAB_URL;
    const partition = normalizePartition(options?.partition);
    this.configureBrowsingSession(partition);

    const view = new WebContentsView({
      webPreferences: {
        partition,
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
      partition,
      title: options?.title ?? (isStartNewTab ? '新标签页' : '加载中…'),
      url: isStartNewTab ? NEWTAB_URL : initialUrl,
      faviconRequestSeq: 0,
      docSeq: 1,
      selectedForTask: options?.selected ?? false,
      leasedByAgents: new Set<string>(),
    };
    this.tabs.set(id, managed);

    const wc = view.webContents;

    // Open safe http(s) popup links as controlled tabs
    wc.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://') || url.startsWith('http://')) {
        this.createTab(url, { activate: true });
      }
      return { action: 'deny' };
    });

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
      if (managed.url !== NEWTAB_URL) {
        managed.title = title || managed.url;
        this.onChange();
      }
    });

    wc.on('page-favicon-updated', (_e, favicons) => {
      if (favicons.length === 0 || managed.url === NEWTAB_URL) return;
      managed.faviconRequestSeq += 1;
      const reqSeq = managed.faviconRequestSeq;
      const partition = managed.partition;
      const browsingSession = session.fromPartition(partition);
      void resolveFaviconDataUrl(
        favicons,
        (url, init) => browsingSession.fetch(url, init),
        { cache: this.faviconCache, cacheKeyPrefix: partition },
      ).then((dataUrl) => {
        if (!dataUrl) return;
        if (this.tabs.get(id) !== managed) return;
        if (wc.isDestroyed() || managed.url === NEWTAB_URL) return;
        if (managed.faviconRequestSeq !== reqSeq) return;
        if (managed.faviconUrl === dataUrl) return;
        managed.faviconUrl = dataUrl;
        this.onChange();
      });
    });

    wc.on('did-start-loading', () => {
      this.onChange();
    });

    wc.on('did-stop-loading', () => {
      if (managed.url !== NEWTAB_URL) {
        const currentUrl = wc.getURL();
        if (currentUrl && currentUrl !== 'about:blank') {
          managed.url = currentUrl;
        }
        managed.title = wc.getTitle() || managed.title;
      }
      this.onChange();
    });

    // Increment documentVersion on every navigation AND SPA in-page pushState/hash switch (T06 & T15)
    wc.on('did-navigate', (_e, navUrl) => {
      if (navUrl === 'about:blank') return;
      if (managed.url && managed.url !== navUrl) {
        try {
          const prevOrigin = new URL(managed.url).origin;
          const nextOrigin = new URL(navUrl).origin;
          if (prevOrigin !== nextOrigin) {
            this.headerTaintsByWebContentsId.delete(wc.id);
            managed.faviconUrl = undefined;
            managed.faviconRequestSeq += 1;
          }
        } catch {
          this.headerTaintsByWebContentsId.delete(wc.id);
          managed.faviconUrl = undefined;
          managed.faviconRequestSeq += 1;
        }
        managed.docSeq += 1;
      }
      managed.url = navUrl;
      this.syncLayout();
      this.onChange();
    });

    wc.on('destroyed', () => {
      this.headerTaintsByWebContentsId.delete(wc.id);
    });

    wc.on('did-navigate-in-page', (_e, navUrl) => {
      if (navUrl === 'about:blank') return;
      if (managed.url && managed.url !== navUrl) {
        managed.docSeq += 1;
        managed.url = navUrl;
        this.onChange();
      }
    });

    wc.on('found-in-page', (_e, result) => {
      if (managed.findRequestId !== result.requestId || this.activeTabId !== id) return;
      this.onFindResult?.({
        tabId: id,
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
      });
    });

    wc.on('context-menu', (_e, params) => {
      const template: Electron.MenuItemConstructorOptions[] = [];
      const linkUrl = params.linkURL?.trim() ?? '';
      if (linkUrl.startsWith('https://') || linkUrl.startsWith('http://')) {
        template.push(
          {
            label: 'Open Link in New Tab',
            click: () => {
              this.createTab(linkUrl, { activate: false, partition: managed.partition });
            },
          },
          {
            label: 'Copy Link Address',
            click: () => {
              clipboard.writeText(linkUrl);
            },
          },
          { type: 'separator' },
        );
      }

      const selectedText = params.selectionText?.trim() ?? '';
      if (selectedText) {
        const preview =
          selectedText.length > 24 ? `${selectedText.slice(0, 24)}…` : selectedText;
        template.push(
          { role: 'copy' },
          {
            label: `Search Google for "${preview}"`,
            click: () => {
              this.createTab(
                `https://www.google.com/search?q=${encodeURIComponent(selectedText)}`,
                { activate: true, partition: managed.partition },
              );
            },
          },
          { type: 'separator' },
        );
      }

      if (params.isEditable) {
        template.push(
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
          { type: 'separator' },
        );
      }

      template.push(
        {
          label: 'Back',
          enabled: !wc.isDestroyed() && wc.navigationHistory.canGoBack(),
          click: () => this.goBack(id),
        },
        {
          label: 'Forward',
          enabled: !wc.isDestroyed() && wc.navigationHistory.canGoForward(),
          click: () => this.goForward(id),
        },
        {
          label: 'Reload',
          enabled: managed.url !== NEWTAB_URL,
          click: () => this.reload(id),
        },
        { type: 'separator' },
        {
          label: 'Zoom In',
          click: () => this.adjustZoom(id, 'in'),
        },
        {
          label: 'Zoom Out',
          click: () => this.adjustZoom(id, 'out'),
        },
        {
          label: 'Reset Zoom (100%)',
          click: () => this.adjustZoom(id, 'reset'),
        },
      );

      if (!app.isPackaged) {
        template.push(
          { type: 'separator' },
          {
            label: 'Inspect Element',
            click: () => {
              if (!wc.isDestroyed()) {
                wc.inspectElement(params.x, params.y);
              }
            },
          },
        );
      }

      const menu = Menu.buildFromTemplate(template);
      menu.popup({ window: this.win });
    });

    if (!isStartNewTab) {
      void wc.loadURL(this.normalizeUrlOrSearch(initialUrl));
    }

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

    const wc = managed.view.webContents;
    const wcUrl = !wc.isDestroyed() ? wc.getURL() : '';
    const liveUrl = wcUrl && wcUrl !== 'about:blank' ? wcUrl : managed.url;
    if (managed.url !== NEWTAB_URL && liveUrl && liveUrl !== NEWTAB_URL && liveUrl !== 'about:blank') {
      this.closedTabs.push({
        url: liveUrl,
        title: managed.title,
        partition: managed.partition,
      });
      if (this.closedTabs.length > 20) {
        this.closedTabs.shift();
      }
    }

    const children = this.win.contentView.children;
    if (children.includes(managed.view)) {
      this.win.contentView.removeChildView(managed.view);
    }
    this.headerTaintsByWebContentsId.delete(wc.id);
    wc.close();
    this.tabs.delete(tabId);

    if (this.tabs.size === 0) {
      const fresh = this.createTab(NEWTAB_URL, { activate: true });
      this.activeTabId = fresh.id;
    } else if (this.activeTabId === tabId) {
      const remaining = [...this.tabs.keys()];
      this.activeTabId = remaining.at(-1) ?? null;
    }
    this.syncLayout();
    this.onChange();
  }

  reopenClosedTab(): BrowserTabInfo | null {
    const entry = this.closedTabs.pop();
    if (!entry) return null;
    return this.createTab(entry.url, {
      activate: true,
      partition: entry.partition,
      title: entry.title,
    });
  }

  adjustZoom(tabId: string, action: 'in' | 'out' | 'reset'): number {
    const managed = this.tabs.get(tabId);
    if (!managed || managed.url === NEWTAB_URL) return 100;
    const wc = managed.view.webContents;
    if (wc.isDestroyed()) return 100;
    const current = wc.getZoomFactor();
    const rawNext =
      action === 'reset'
        ? 1
        : action === 'in'
          ? current + 0.1
          : current - 0.1;
    const next = Math.round(Math.min(2.5, Math.max(0.5, rawNext)) * 100) / 100;
    wc.setZoomFactor(next);
    this.onChange();
    return Math.round(next * 100);
  }

  findInPage(
    tabId: string,
    query: string,
    options?: { forward?: boolean; findNext?: boolean },
  ): void {
    const managed = this.tabs.get(tabId);
    if (!managed || managed.url === NEWTAB_URL) return;
    const wc = managed.view.webContents;
    if (wc.isDestroyed()) return;
    const trimmed = query;
    if (!trimmed) {
      managed.findRequestId = undefined;
      wc.stopFindInPage('clearSelection');
      this.onFindResult?.({ tabId, activeMatchOrdinal: 0, matches: 0 });
      return;
    }
    managed.findRequestId = wc.findInPage(trimmed, {
      forward: options?.forward ?? true,
      // In Electron this flag starts a new find session, unlike "next match".
      findNext: options?.findNext ?? true,
    });
  }

  stopFindInPage(tabId: string): void {
    const managed = this.tabs.get(tabId);
    if (!managed) return;
    const wc = managed.view.webContents;
    if (wc.isDestroyed()) return;
    managed.findRequestId = undefined;
    wc.stopFindInPage('clearSelection');
  }

  activateTab(tabId: string | null): void {
    if (tabId !== null && !this.tabs.has(tabId)) return;
    this.activeTabId = tabId;
    this.syncLayout();
    this.onChange();
  }

  navigate(tabId: string, urlOrQuery: string): void {
    const managed = this.tabs.get(tabId);
    if (!managed) return;
    const trimmed = urlOrQuery.trim();
    if (!trimmed || trimmed === NEWTAB_URL) {
      managed.url = NEWTAB_URL;
      managed.title = '新标签页';
      managed.faviconUrl = undefined;
      managed.faviconRequestSeq += 1;
      managed.selectedForTask = false;
      this.syncLayout();
      this.onChange();
      return;
    }

    const target = this.normalizeUrlOrSearch(trimmed);
    managed.docSeq += 1;
    managed.url = target;
    managed.title = '加载中…';
    managed.faviconUrl = undefined;
    managed.faviconRequestSeq += 1;
    this.syncLayout();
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
    if (!managed || managed.url === NEWTAB_URL) return;
    managed.docSeq += 1;
    managed.view.webContents.reload();
    this.onChange();
  }

  toggleSelected(tabId: string): BrowserTabInfo[] {
    const managed = this.tabs.get(tabId);
    if (managed && managed.url !== NEWTAB_URL) {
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

  /**
   * Keeps active tab visible in the main viewport while keeping background Agent-leased tabs
   * attached off-screen with background throttling disabled so concurrent SPA DOM captures never stall.
   */
  private syncLayout(): void {
    if (this.win.isDestroyed()) return;
    const children = this.win.contentView.children;

    for (const [id, managed] of this.tabs.entries()) {
      const isNewTab = managed.url === NEWTAB_URL;
      const isForeground =
        !isNewTab &&
        this.bounds.visible &&
        this.activeTabId === id &&
        this.bounds.width > 10 &&
        this.bounds.height > 10;
      const isLeasedOffscreen = !isNewTab && !isForeground && managed.leasedByAgents.size > 0;

      if (isForeground) {
        if (!children.includes(managed.view)) {
          this.win.contentView.addChildView(managed.view);
        }
        managed.view.setBounds({
          x: Math.round(this.bounds.x),
          y: Math.round(this.bounds.y),
          width: Math.round(this.bounds.width),
          height: Math.round(this.bounds.height),
        });
        if (typeof managed.view.setBorderRadius === 'function') {
          managed.view.setBorderRadius(10);
        }
        managed.view.setVisible(true);
      } else if (isLeasedOffscreen) {
        if (!children.includes(managed.view)) {
          this.win.contentView.addChildView(managed.view);
        }
        managed.view.setBounds({
          x: -20000,
          y: 0,
          width: Math.max(1024, Math.round(this.bounds.width)),
          height: Math.max(720, Math.round(this.bounds.height)),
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
    return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
  }

  private toTabInfo(managed: ManagedTab): BrowserTabInfo {
    const wc = managed.view.webContents;
    const isNewTab = managed.url === NEWTAB_URL;
    const wcUrl = !wc.isDestroyed() ? wc.getURL() : '';
    const liveUrl = isNewTab
      ? NEWTAB_URL
      : wcUrl && wcUrl !== 'about:blank'
        ? wcUrl
        : managed.url;
    return {
      id: managed.id,
      title: isNewTab ? '新标签页' : managed.title,
      url: liveUrl,
      sanitizedUrl: isNewTab ? NEWTAB_URL : sanitizeUrl(liveUrl),
      faviconUrl: isNewTab ? undefined : managed.faviconUrl,
      isNewTab,
      partition: managed.partition,
      documentVersion: `doc_v${managed.docSeq}`,
      isLoading: !isNewTab && !wc.isDestroyed() && wc.isLoading(),
      canGoBack: !isNewTab && !wc.isDestroyed() && wc.navigationHistory.canGoBack(),
      canGoForward: !isNewTab && !wc.isDestroyed() && wc.navigationHistory.canGoForward(),
      selectedForTask: isNewTab ? false : managed.selectedForTask,
      leasedByAgents: [...managed.leasedByAgents],
      zoomPercent: !isNewTab && !wc.isDestroyed() ? Math.round(wc.getZoomFactor() * 100) : 100,
    };
  }

  // ===== BrowserEngine & Controlled Container implementation =====

  listControlledTabs(): ControlledTabSummary[] {
    return this.listTabs()
      .filter((t) => !t.isNewTab)
      .map((t) => ({
        tabId: t.id,
        title: t.title,
        sanitizedUrl: t.sanitizedUrl,
        documentVersion: t.documentVersion,
        isActive: this.activeTabId === t.id,
        isLeasedByAgent: (t.leasedByAgents?.length ?? 0) > 0,
      }));
  }

  openControlledTab(url: string, options?: { activate?: boolean }): ControlledTabSummary {
    if (!url.startsWith('https://') && !url.startsWith('http://')) {
      throw new Error('Only http:// and https:// URLs are permitted.');
    }
    const created = this.createTab(url, { activate: options?.activate !== false });
    return {
      tabId: created.id,
      title: created.title,
      sanitizedUrl: created.sanitizedUrl,
      documentVersion: created.documentVersion,
      isActive: this.activeTabId === created.id,
      isLeasedByAgent: false,
    };
  }

  acquireTabLease(sourceId: string, agentId: string): void {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed()) return;
    managed.leasedByAgents.add(agentId);
    managed.view.webContents.setBackgroundThrottling(false);
    this.syncLayout();
    this.onChange();
  }

  releaseTabLease(sourceId: string, agentId: string): void {
    const managed = this.tabs.get(sourceId);
    if (!managed) return;
    managed.leasedByAgents.delete(agentId);
    if (managed.leasedByAgents.size === 0 && !managed.view.webContents.isDestroyed()) {
      managed.view.webContents.setBackgroundThrottling(true);
    }
    this.syncLayout();
    this.onChange();
  }

  async captureVisibleText(sourceId: string, signal?: AbortSignal): Promise<CapturedPage> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed() || managed.url === NEWTAB_URL) {
      throw new Error(`Tab not ready for capture: ${sourceId}`);
    }
    if (signal?.aborted) {
      throw new Error('ABORTED');
    }

    const wc = managed.view.webContents;
    if (wc.isLoading()) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 4500);
        wc.once('did-stop-loading', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    const extracted = await this.executeInIsolatedWorld<{
      title: string;
      visibleText: string;
      authWallDetected?: boolean;
    }>(wc, buildDomCaptureScript());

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
      authWallDetected: Boolean(extracted.authWallDetected),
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
        const res = await this.executeInIsolatedWorld<{ found?: boolean }>(
          managed.view.webContents,
          buildDomHighlightQuoteScript(exactText),
        );
        return Boolean(res?.found);
      } catch {
        return false;
      }
    }
    return true;
  }

  async getSessionTaints(sourceId: string): Promise<string[]> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed() || managed.url === NEWTAB_URL) {
      return [];
    }

    const taints = new Set<string>();
    const wcId = managed.view.webContents.id;
    const headerSet = this.headerTaintsByWebContentsId.get(wcId);
    if (headerSet) {
      for (const v of headerSet) taints.add(v);
    }

    const info = this.toTabInfo(managed);
    if (info.url.startsWith('http://') || info.url.startsWith('https://')) {
      try {
        const browsingSession = session.fromPartition(managed.partition);
        const cookies = await browsingSession.cookies.get({ url: info.url });
        for (const c of cookies) {
          if (c.value && c.value.length >= 8) {
            taints.add(c.value);
          }
        }
      } catch {
        // Ignore cookie lookup failures for inaccessible URLs
      }
    }

    return [...taints];
  }

  async extractErrorRecord(
    sourceId: string,
    profile: ErrorExtractorProfile = DEFAULT_ERROR_EXTRACTOR_PROFILE,
  ): Promise<ErrorRecordExtractionResult> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed() || managed.url === NEWTAB_URL) {
      return {
        ok: false,
        errorCode: 'TAB_UNAVAILABLE',
        message: '请先在 Intra 中选择或打开一个内部报错详情标签页。',
      };
    }

    const wc = managed.view.webContents;
    if (wc.isLoading()) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3500);
        wc.once('did-stop-loading', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    const { result } = await waitForStableExtraction<ErrorRecordExtractionResult>(
      async () => {
        const raw = await this.executeInIsolatedWorld<RawDomErrorCandidate>(
          wc,
          buildDomErrorExtractScript(profile),
        );
        const info = this.toTabInfo(managed);
        const sessionTaints = await this.getSessionTaints(sourceId);
        return finalizeErrorRecordExtraction({
          raw,
          url: info.url,
          documentVersion: info.documentVersion,
          profile,
          sessionTaints,
        });
      },
      {
        maxAttempts: 3,
        intervalMs: 250,
        shouldRetry: (res) => !res.ok && classifyExtractionFailure(res.errorCode) === 'transient',
      },
    );
    return result;
  }

  async clearAirlockOverlays(): Promise<void> {
    await Promise.all([...this.tabs.values()]
      .filter((tab) => tab.hasAirlockOverlay)
      .map((tab) => this.setAirlockOverlay(tab.id, 'clear')));
  }

  async setAirlockOverlay(
    sourceId: string,
    mode: 'auto' | 'landmark' | 'clear',
    fieldSelectors?: string[],
    agentLabel?: string,
  ): Promise<{ includedCount: number; excludedCount: number }> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed() || managed.url === NEWTAB_URL) {
      return { includedCount: 0, excludedCount: 0 };
    }
    managed.hasAirlockOverlay = mode !== 'clear';
    try {
      const res = await this.executeInIsolatedWorld<{
        includedCount?: number;
        excludedCount?: number;
      }>(
        managed.view.webContents,
        buildDomAirlockOverlayScript({ mode, fieldSelectors, agentLabel }),
      );
      return {
        includedCount: res?.includedCount ?? 0,
        excludedCount: res?.excludedCount ?? 0,
      };
    } catch {
      return { includedCount: 0, excludedCount: 0 };
    }
  }

  async extractSemanticLandmark(sourceId: string): Promise<ErrorRecordExtractionResult> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed() || managed.url === NEWTAB_URL) {
      return {
        ok: false,
        errorCode: 'TAB_UNAVAILABLE',
        message: '请先在 Intra 中选择或打开一个网页标签页。',
      };
    }

    const wc = managed.view.webContents;
    if (wc.isLoading()) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3500);
        wc.once('did-stop-loading', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    const { result } = await waitForStableExtraction<ErrorRecordExtractionResult>(
      async () => {
        const raw = await this.executeInIsolatedWorld<RawDomLandmarkCandidate>(
          wc,
          buildDomSemanticLandmarkScript(),
        );
        const info = this.toTabInfo(managed);
        const sessionTaints = await this.getSessionTaints(sourceId);
        return finalizeSemanticLandmarkExtraction({
          raw,
          url: info.url,
          documentVersion: info.documentVersion,
          sessionTaints,
        });
      },
      {
        maxAttempts: 3,
        intervalMs: 250,
        shouldRetry: (res) => !res.ok && classifyExtractionFailure(res.errorCode) === 'transient',
      },
    );
    return result;
  }

  async observePage(sourceId: string): Promise<ObservedPageSnapshot> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed() || managed.url === NEWTAB_URL) {
      throw new Error('请先在左侧打开一个网页标签页。');
    }

    const wc = managed.view.webContents;
    if (wc.isLoading()) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 4500);
        wc.once('did-stop-loading', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    const extracted = await this.executeInIsolatedWorld<{
      title: string;
      visibleText: string;
      authWallDetected?: boolean;
    }>(wc, buildDomCaptureScript());
    const refs =
      (await this.executeInIsolatedWorld<InteractiveRefEntry[]>(
        wc,
        buildDomInteractiveRefsScript(),
      )) ?? [];
    const sessionTaints = await this.getSessionTaints(sourceId);
    const scrubbedText = sanitizePayloadValue(extracted?.visibleText ?? '', { sessionTaints });
    const sanitizedRefs = refs.map((r) => ({
      ...r,
      name:
        r.inputType === 'password'
          ? '[REDACTED_PASSWORD_FIELD]'
          : sanitizePayloadValue(r.name, { sessionTaints }),
    }));
    const info = this.toTabInfo(managed);
    const contentHash = createHash('sha256')
      .update(scrubbedText)
      .digest('hex')
      .slice(0, 16);

    return {
      tabId: sourceId,
      title: extracted?.title || info.title,
      sanitizedUrl: info.sanitizedUrl,
      stateFingerprint: `${info.documentVersion}:${contentHash}`,
      visibleText: scrubbedText,
      refs: sanitizedRefs,
      authWallDetected: Boolean(extracted?.authWallDetected),
    };
  }

  async navigateControlled(
    sourceId: string,
    url: string,
    options?: { allowFile?: boolean },
  ): Promise<{ tabId: string; sanitizedUrl: string; title: string; documentVersion: string }> {
    const trimmed = url.trim();
    const allowFile = options?.allowFile === true;
    const schemeAllowed =
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      (allowFile && trimmed.startsWith('file://'));
    if (!schemeAllowed) {
      throw new Error(
        allowFile
          ? 'Only http://, https://, or local starter URLs are permitted.'
          : 'Only http:// and https:// URLs are permitted.',
      );
    }

    let managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed()) {
      const created = this.createTab(trimmed, { activate: true });
      managed = this.tabs.get(created.id)!;
    } else {
      managed.docSeq += 1;
      managed.url = trimmed;
      managed.title = '加载中…';
      managed.faviconUrl = undefined;
      managed.faviconRequestSeq += 1;
      this.activateTab(managed.id);
      void managed.view.webContents.loadURL(trimmed);
    }

    const wc = managed.view.webContents;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 6000);
      wc.once('did-stop-loading', () => {
        clearTimeout(timer);
        resolve();
      });
    });

    const info = this.toTabInfo(managed);
    return {
      tabId: managed.id,
      sanitizedUrl: info.sanitizedUrl,
      title: info.title,
      documentVersion: info.documentVersion,
    };
  }

  async clickRef(
    sourceId: string,
    refNumber: number,
    actorLabel = 'Intra AI',
  ): Promise<{ ok: boolean; label?: string; error?: string }> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed() || managed.url === NEWTAB_URL) {
      return { ok: false, error: 'TAB_UNAVAILABLE' };
    }
    this.activateTab(sourceId);
    try {
      const preview = await this.executeInIsolatedWorld<{ ok?: boolean }>(
        managed.view.webContents,
        buildDomPreviewRefCursorScript(refNumber, actorLabel, 'click'),
      );
      if (preview?.ok) {
        await new Promise((resolve) => setTimeout(resolve, 320));
      }
    } catch {
      // Proceed straight to guarded click action
    }
    const res = await this.executeInIsolatedWorld<{
      ok?: boolean;
      label?: string;
      error?: string;
    }>(managed.view.webContents, buildDomClickRefScript(refNumber, actorLabel));
    return {
      ok: Boolean(res?.ok),
      label: res?.label,
      error: res?.error,
    };
  }

  async fillRef(
    sourceId: string,
    refNumber: number,
    value: string,
    actorLabel = 'Intra AI',
  ): Promise<{ ok: boolean; label?: string; error?: string }> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed() || managed.url === NEWTAB_URL) {
      return { ok: false, error: 'TAB_UNAVAILABLE' };
    }
    this.activateTab(sourceId);
    try {
      const preview = await this.executeInIsolatedWorld<{ ok?: boolean }>(
        managed.view.webContents,
        buildDomPreviewRefCursorScript(refNumber, actorLabel, 'fill'),
      );
      if (preview?.ok) {
        await new Promise((resolve) => setTimeout(resolve, 320));
      }
    } catch {
      // Proceed straight to guarded fill action
    }
    const res = await this.executeInIsolatedWorld<{
      ok?: boolean;
      label?: string;
      error?: string;
    }>(managed.view.webContents, buildDomFillRefScript(refNumber, value, actorLabel));
    return {
      ok: Boolean(res?.ok),
      label: res?.label,
      error: res?.error,
    };
  }

  async scrollPage(
    sourceId: string,
    direction: 'down' | 'up' | 'top' | 'bottom',
    amount?: number,
    actorLabel = 'Intra AI',
  ): Promise<{ ok: boolean }> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed() || managed.url === NEWTAB_URL) {
      return { ok: false };
    }
    this.activateTab(sourceId);
    const res = await this.executeInIsolatedWorld<{ ok?: boolean }>(
      managed.view.webContents,
      buildDomScrollScript(direction, amount, actorLabel),
    );
    return { ok: Boolean(res?.ok) };
  }

  async setRefOverlay(
    sourceId: string,
    enabled: boolean,
  ): Promise<{ ok: boolean; safeCount: number; lockedCount: number }> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed() || managed.url === NEWTAB_URL) {
      return { ok: false, safeCount: 0, lockedCount: 0 };
    }
    try {
      const res = await this.executeInIsolatedWorld<{
        ok?: boolean;
        safeCount?: number;
        lockedCount?: number;
      }>(managed.view.webContents, buildDomRefOverlayScript(enabled));
      return {
        ok: Boolean(res?.ok),
        safeCount: Number(res?.safeCount ?? 0),
        lockedCount: Number(res?.lockedCount ?? 0),
      };
    } catch {
      return { ok: false, safeCount: 0, lockedCount: 0 };
    }
  }

  async clearAgentCursor(sourceId: string): Promise<void> {
    const managed = this.tabs.get(sourceId);
    if (!managed || managed.view.webContents.isDestroyed() || managed.url === NEWTAB_URL) {
      return;
    }
    try {
      await this.executeInIsolatedWorld(
        managed.view.webContents,
        buildDomClearAgentCursorScript(),
      );
    } catch {
      // Best-effort visual teardown in Isolated World
    }
  }

  async captureActiveViewSnapshot(): Promise<{
    png: Buffer;
    bounds: { x: number; y: number; width: number; height: number };
  } | null> {
    if (!this.activeTabId || !this.bounds.visible) {
      return null;
    }
    const managed = this.tabs.get(this.activeTabId);
    if (
      !managed ||
      managed.url === NEWTAB_URL ||
      managed.view.webContents.isDestroyed()
    ) {
      return null;
    }
    const bounds = managed.view.getBounds();
    if (bounds.width <= 10 || bounds.height <= 10) {
      return null;
    }
    const img = await managed.view.webContents.capturePage();
    return { png: img.toPNG(), bounds };
  }
}
