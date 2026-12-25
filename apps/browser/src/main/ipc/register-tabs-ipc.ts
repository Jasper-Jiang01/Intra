import type { ViewportBounds } from '../../shared/ipc-types.ts';
import { NEWTAB_URL } from '../tab-manager.ts';
import type { MainIpcContext } from './types.ts';

export function registerTabsIpc(ctx: MainIpcContext): void {
  const { handleTrusted, assertTrustedSender, tabManager, resolveFixtureUrl } = ctx;

  handleTrusted('tabs:list', (e) => {
    assertTrustedSender(e);
    return {
      tabs: tabManager.listTabs(),
      activeTabId: tabManager.getActiveTabId(),
    };
  });

  handleTrusted('tabs:create', (e, url?: string, partition?: string) => {
    assertTrustedSender(e);
    return tabManager.createTab(url || NEWTAB_URL, { activate: true, partition });
  });

  handleTrusted('tabs:openBenchmarkSample', (e) => {
    assertTrustedSender(e);
    return [
      tabManager.createTab(resolveFixtureUrl('page_a.html'), { selected: true, activate: true }),
      tabManager.createTab(resolveFixtureUrl('page_b.html'), { selected: true, activate: false }),
      tabManager.createTab(resolveFixtureUrl('page_c.html'), { selected: true, activate: false }),
    ];
  });

  handleTrusted('tabs:openErrorConsoleSample', (e) => {
    assertTrustedSender(e);
    const mainSample = tabManager.createTab(
      resolveFixtureUrl('fixture-error-dashboard-sanitized.html'),
      { activate: true },
    );
    tabManager.createTab(resolveFixtureUrl('internal_error_console.html'), { activate: false });
    return mainSample;
  });

  handleTrusted('tabs:close', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager.closeTab(tabId);
  });

  handleTrusted('tabs:reopenClosed', (e) => {
    assertTrustedSender(e);
    return tabManager.reopenClosedTab();
  });

  handleTrusted('tabs:adjustZoom', (e, tabId: string, action: 'in' | 'out' | 'reset') => {
    assertTrustedSender(e);
    return tabManager.adjustZoom(tabId, action);
  });

  handleTrusted(
    'tabs:findInPage',
    (e, tabId: string, query: string, options?: { forward?: boolean; findNext?: boolean }) => {
      assertTrustedSender(e);
      tabManager.findInPage(tabId, query, options);
    },
  );

  handleTrusted('tabs:stopFindInPage', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager.stopFindInPage(tabId);
  });

  handleTrusted('tabs:activate', (e, tabId: string | null) => {
    assertTrustedSender(e);
    tabManager.activateTab(tabId);
  });

  handleTrusted('tabs:navigate', (e, tabId: string, urlOrQuery: string) => {
    assertTrustedSender(e);
    tabManager.navigate(tabId, urlOrQuery);
  });

  handleTrusted('tabs:goBack', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager.goBack(tabId);
  });

  handleTrusted('tabs:goForward', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager.goForward(tabId);
  });

  handleTrusted('tabs:reload', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager.reload(tabId);
  });

  handleTrusted('tabs:toggleSelected', (e, tabId: string) => {
    assertTrustedSender(e);
    return tabManager.toggleSelected(tabId);
  });

  handleTrusted('tabs:setViewportBounds', (e, bounds: ViewportBounds) => {
    assertTrustedSender(e);
    tabManager.setViewportBounds(bounds);
  });

  handleTrusted(
    'tabs:setAirlockOverlay',
    (e, tabId: string, mode: 'auto' | 'landmark' | 'clear') => {
      assertTrustedSender(e);
      return tabManager.setAirlockOverlay(tabId, mode);
    },
  );

  handleTrusted('tabs:setRefOverlay', (e, tabId: string, enabled: boolean) => {
    assertTrustedSender(e);
    return tabManager.setRefOverlay(tabId, enabled);
  });

  handleTrusted('tabs:focusQuote', (e, sourceId: string, exactText?: string) => {
    assertTrustedSender(e);
    return tabManager.focusSource(sourceId, exactText);
  });
}
