import { Globe, Loader2 } from 'lucide-react';
import { ActionIcon } from './ui/action-icon';
import { useState } from 'react';
import type { BrowserTabInfo } from '../../shared/ipc-types.ts';
import type { ActiveSurface } from '@/lib/app-helpers';
import { useI18n } from '@/i18n/index.tsx';

function TabFavicon({ src }: { src?: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || failedSrc === src) {
    return <Globe size={13} style={{ flexShrink: 0, opacity: 0.65 }} />;
  }
  return (
    <img
      src={src}
      alt=""
      className="tab-favicon"
      onError={() => setFailedSrc(src)}
    />
  );
}

export interface LeftTabsRailProps {
  preview?: boolean;
  collapsed: boolean;
  onCollapse: () => void;
  activeWebTab: BrowserTabInfo | null;
  visibleTabs: BrowserTabInfo[];
  surface: ActiveSurface | null;
  aiTargetTabId: string | null;
  viewportFrameState: 'idle' | 'loading' | 'live' | 'paused' | 'frozen';
  activeAgentColor: string;
  onNewTab: () => void;
  onReopenClosedTab?: () => void;
  onOpenSettings: () => void;
  onSwitchToWebTab: (tabId: string) => void;
}

export function LeftTabsRail({
  preview,
  collapsed,
  onCollapse,
  activeWebTab,
  visibleTabs,
  surface,
  aiTargetTabId,
  viewportFrameState,
  activeAgentColor,
  onNewTab,
  onOpenSettings,
  onSwitchToWebTab,
}: LeftTabsRailProps) {
  const { t } = useI18n();

  return (
    <aside
      className={`ego-sidebar ${collapsed ? 'is-collapsed' : ''}`}
      aria-label={t('toolbar.tabsAndSpacesAria')}
      aria-hidden={collapsed}
      inert={collapsed || undefined}
    >
      <div className="ego-sidebar-inner">
        <div className="col-header left-col-header">
          <button
            type="button"
            className="icon-btn active"
            title={t('toolbar.toggleLeftSidebarCollapse')}
            aria-label={t('toolbar.toggleLeftSidebarCollapse')}
            onClick={onCollapse}
          >
            <ActionIcon name="PanelLeft" />
          </button>

          <div className="nav-group">
            <button
              type="button"
              className="icon-btn"
              disabled={!activeWebTab?.canGoBack}
              onClick={() => activeWebTab && void window.intra.tabs.goBack(activeWebTab.id)}
              title={t('toolbar.back')}
            >
              <ActionIcon name="ArrowLeft" />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={!activeWebTab?.canGoForward}
              onClick={() => activeWebTab && void window.intra.tabs.goForward(activeWebTab.id)}
              title={t('toolbar.forward')}
            >
              <ActionIcon name="ArrowRight" />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={!activeWebTab || activeWebTab.isNewTab}
              onClick={() => activeWebTab && void window.intra.tabs.reload(activeWebTab.id)}
              title={t('toolbar.reload')}
            >
              <span className={activeWebTab?.isLoading ? 'spin' : ''}><ActionIcon name="RotateCw" /></span>
            </button>
          </div>
        </div>

        <div
          className="ego-tabs-section"
          role="tablist"
          aria-label={t('toolbar.currentSpaceTabsAria')}
        >
          <div className="ego-section-label">
            <span>{t('toolbar.tabsHeading')}</span>
            <span>{visibleTabs.length}</span>
          </div>
          {visibleTabs.map((tab) => {
            const isActive = surface?.kind === 'web' && surface.tabId === tab.id;
            const title = isActive && preview ? 'DEMO-001 · 报错' : tab.title || t('common.newTab');
            const isAiTarget = aiTargetTabId === tab.id;
            return (
              <div
                key={tab.id}
                role="tab"
                tabIndex={0}
                aria-selected={isActive}
                title={title}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSwitchToWebTab(tab.id);
                  }
                }}
                className={`ego-tab-item ${isActive ? 'active' : ''}`}
                onClick={() => onSwitchToWebTab(tab.id)}
              >
                {tab.isLoading ? (
                  <Loader2 size={13} className="spin" style={{ flexShrink: 0 }} />
                ) : tab.isNewTab ? (
                  <ActionIcon name="Compass" />
                ) : (
                  <TabFavicon src={tab.faviconUrl} />
                )}

                <span className="tab-label">{title}</span>
                {isAiTarget && (
                  <span
                    className="ego-space-ai-pulse"
                    title={t('toolbar.aiTargetTitle')}
                    style={
                      viewportFrameState === 'paused'
                        ? {
                            background: '#d97706',
                            boxShadow: '0 0 0 3px rgba(245, 158, 11, 0.28)',
                          }
                        : viewportFrameState === 'live'
                          ? {
                              background: activeAgentColor,
                              boxShadow: `0 0 0 3px color-mix(in srgb, ${activeAgentColor} 28%, transparent)`,
                            }
                          : undefined
                    }
                  />
                )}
                <button
                  type="button"
                  className="tab-close-btn"
                  title={t('toolbar.closeTab')}
                  onClick={(e) => {
                    e.stopPropagation();
                    void window.intra.tabs.close(tab.id);
                  }}
                >
                  <ActionIcon name="Close" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            className="ego-new-tab-btn"
            title={t('toolbar.newIsolatedTabTitle')}
            onClick={onNewTab}
          >
            <ActionIcon name="Plus" />
            <span>{t('toolbar.newTabBtn')}</span><kbd className="act-shortcut">⌘ T</kbd>
          </button>
        </div>

        <div className="ego-bottom-dock">
          <button
            type="button"
            className="ego-dock-icon-btn settings-launcher"
            aria-haspopup="dialog"
            title={t('toolbar.settingsTitle')}
            aria-label={t('toolbar.settingsAria')}
            onClick={onOpenSettings}
          >
            <ActionIcon name="Settings" />
            {t('settings.dialogAria')}
          </button>
        </div>
      </div>
    </aside>
  );
}
