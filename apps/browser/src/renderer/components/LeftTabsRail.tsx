import {
  ArrowLeft,
  ArrowRight,
  Compass,
  FileText,
  Globe,
  Loader2,
  PanelLeft,
  Plus,
  RotateCcw,
  RotateCw,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type { BrowserTabInfo, TaskListEntry } from '../../shared/ipc-types.ts';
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
  collapsed: boolean;
  onCollapse: () => void;
  activeWebTab: BrowserTabInfo | null;
  visibleTabs: BrowserTabInfo[];
  surface: ActiveSurface | null;
  aiTargetTabId: string | null;
  viewportFrameState: 'idle' | 'loading' | 'live' | 'paused' | 'frozen';
  activeAgentColor: string;
  activePartition: 'browsing' | 'prod' | 'staging';
  onReopenClosedTab: () => void;
  currentTaskEntry: TaskListEntry | null;
  onSwitchToWebTab: (tabId: string) => void;
  onSwitchToTaskTab: (taskId: string) => void;
}

export function LeftTabsRail({
  collapsed,
  onCollapse,
  activeWebTab,
  visibleTabs,
  surface,
  aiTargetTabId,
  viewportFrameState,
  activeAgentColor,
  activePartition,
  onReopenClosedTab,
  currentTaskEntry,
  onSwitchToWebTab,
  onSwitchToTaskTab,
}: LeftTabsRailProps) {
  const { locale, setLocale, t } = useI18n();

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
            <PanelLeft size={15} />
          </button>

          <div className="nav-group">
            <button
              type="button"
              className="icon-btn"
              disabled={!activeWebTab?.canGoBack}
              onClick={() => activeWebTab && void window.intra.tabs.goBack(activeWebTab.id)}
              title={t('toolbar.back')}
            >
              <ArrowLeft size={15} />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={!activeWebTab?.canGoForward}
              onClick={() => activeWebTab && void window.intra.tabs.goForward(activeWebTab.id)}
              title={t('toolbar.forward')}
            >
              <ArrowRight size={15} />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={!activeWebTab || activeWebTab.isNewTab}
              onClick={() => activeWebTab && void window.intra.tabs.reload(activeWebTab.id)}
              title={t('toolbar.reload')}
            >
              <RotateCw size={14} className={activeWebTab?.isLoading ? 'spin' : ''} />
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
            const isAiTarget = aiTargetTabId === tab.id;
            return (
              <div
                key={tab.id}
                role="tab"
                tabIndex={0}
                aria-selected={isActive}
                title={tab.title || t('common.newTab')}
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
                  <Compass size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
                ) : (
                  <TabFavicon src={tab.faviconUrl} />
                )}

                <span className="tab-label">{tab.title || t('common.newTab')}</span>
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
                  <X size={12} />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            className="ego-new-tab-btn"
            title={t('toolbar.newIsolatedTabTitle')}
            onClick={() => void window.intra.tabs.create(undefined, activePartition)}
          >
            <Plus size={14} style={{ flexShrink: 0 }} />
            <span>{t('toolbar.newTabBtn')}</span>
          </button>

          {currentTaskEntry && (
            <button
              type="button"
              className={`ego-tab-item ${
                surface?.kind === 'task' && surface.taskId === currentTaskEntry.task.id
                  ? 'active'
                  : ''
              }`}
              onClick={() => onSwitchToTaskTab(currentTaskEntry.task.id)}
            >
              <FileText size={13} style={{ flexShrink: 0 }} />
              <span className="tab-label">
                {t('toolbar.compareTabPrefix', { goal: currentTaskEntry.task.goal })}
              </span>
            </button>
          )}
        </div>

        <div className="ego-bottom-dock">
          <div className="ego-dock-actions">
            <button
              type="button"
              className="ego-dock-icon-btn"
              title={t('toolbar.reopenTabTitle')}
              aria-label={t('toolbar.reopenTabTitle')}
              onClick={onReopenClosedTab}
            >
              <RotateCcw size={13.5} />
            </button>
            <button
              type="button"
              className="ego-dock-icon-btn"
              title={t('common.switchLangTitle')}
              aria-label={t('common.switchLangTitle')}
              style={{ fontSize: 10, fontWeight: 700, letterSpacing: '-0.02em' }}
              onClick={() => setLocale(locale === 'zh-CN' ? 'en' : 'zh-CN')}
            >
              {t('common.switchLangBadge')}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
