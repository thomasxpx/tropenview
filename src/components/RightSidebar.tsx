import React, { useEffect, useState } from 'react';
import { quoteHub } from '../services/quotes';
import { activeList, listSymbols, PANEL_MINIMIZE_THRESHOLD, panelWidthMax, useWatchlists, Watchlists } from '../services/watchlists';
import { useAlertsSlice } from '../services/alerts';
import type { AlertRecord } from '../shared/alerts.ts';
import type { IndicatorInstance, RightPanelId } from '../types';
import { AlertsPanel } from './AlertsPanel';
import { ObjectTree } from './ObjectTree';
import { DetailsPanel } from './WatchlistDetails';
import { WatchlistPanel } from './Watchlist';
import { cx } from './ui';
import { IconName, TvIcon } from '../tv/Icon';
import { IconAlert, IconDetails, IconProps, IconWatchlist } from './icons';

/** Right side: watchlist with symbol details, alerts, and the narrow icon rail that switches between them. */

interface RightSidebarProps {
  panel: RightPanelId | null;
  onSelectPanel: (panel: RightPanelId | null) => void;
  activeSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  /** Opens the add-symbol dialog; `after` puts the new symbols below that row. */
  onAddSymbol: (after?: string) => void;
  onCreateAlert: () => void;
  onEditAlert: (alert: AlertRecord) => void;
  /** The focused chart, for the object tree. */
  chartId: string;
  interval: string;
  indicators: IndicatorInstance[];
  onToggleIndicator: (id: string) => void;
  onRemoveIndicator: (id: string) => void;
  onOpenIndicatorSettings: (id: string) => void;
}

const PANELS: Array<{ id: RightPanelId; label: string; icon: React.FC<IconProps> }> = [
  { id: 'watchlist', label: 'Watchlist and details', icon: IconWatchlist },
  { id: 'alerts', label: 'Alerts', icon: IconAlert },
  { id: 'details', label: 'Symbol details', icon: IconDetails },
];

/** TradingView's widget bar: the panels OpenView has, then the buttons kept for the look only. */
const RAIL_TOP: Array<{ icon: IconName; label: string; panel?: RightPanelId }> = [
  { icon: 'railWatchlist', label: 'Watchlist, details, and news', panel: 'watchlist' },
  { icon: 'railAlerts', label: 'Alerts', panel: 'alerts' },
  { icon: 'railObjectTree', label: 'Object tree and data window', panel: 'objects' },
];
const RAIL_BOTTOM: Array<{ icon: IconName; label: string }> = [
  { icon: 'railCopilot', label: 'AI Copilot' },
  { icon: 'railScreeners', label: 'Screeners' },
  { icon: 'railPine', label: 'Pine Editor' },
  { icon: 'railCalendars', label: 'Calendars' },
  { icon: 'railCommunity', label: 'Community' },
  { icon: 'railNotifications', label: 'Notifications' },
  { icon: 'railChats', label: 'Chats' },
  { icon: 'railProducts', label: 'Products' },
  { icon: 'railHelp', label: 'Help Center' },
];

// ---------------------------------------------------------------------------
// Sidebar shell
// ---------------------------------------------------------------------------

export const RightSidebar: React.FC<RightSidebarProps> = (p) => {
  const { panel, activeSymbol } = p;
  const close = () => p.onSelectPanel(null);
  const watchlists = useWatchlists();
  const symbols = listSymbols(activeList(watchlists));
  const [gripping, setGripping] = useState(false);

  /**
   * TradingView's widget bar is dragged at its left edge (`WidgetBarLayout._createDraggable`): never
   * narrower than 200px, closed once the drag goes under 50px, and the page keeps 300px for the chart.
   */
  const startGrip = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = Math.min(watchlists.panelWidth, panelWidthMax(window.innerWidth));
    setGripping(true);
    const stop = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', stop, true);
      window.removeEventListener('pointercancel', stop, true);
      setGripping(false);
    };
    const onMove = (ev: PointerEvent) => {
      const next = w0 - (ev.clientX - x0);
      if (next < PANEL_MINIMIZE_THRESHOLD) {
        // Minimized: the panel closes and keeps the width it had.
        stop();
        p.onSelectPanel(null);
        return;
      }
      Watchlists.setPanelWidth(Math.min(panelWidthMax(window.innerWidth), next));
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', stop, true);
    window.addEventListener('pointercancel', stop, true);
  };

  // A window too narrow for the stored width shows the panel as wide as the page allows.
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const panelWidth = Math.min(watchlists.panelWidth, panelWidthMax(windowWidth));

  // Quotes stream only while a panel that shows them is open.
  const symbolsKey = symbols.join(',');
  useEffect(() => {
    if (panel === 'watchlist') {
      quoteHub.watch('watchlist', [...symbols, activeSymbol]);
    } else if (panel === 'details') {
      quoteHub.watch('watchlist', [activeSymbol]);
    } else {
      quoteHub.watch('watchlist', []);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel, symbolsKey, activeSymbol]);
  useEffect(() => () => quoteHub.watch('watchlist', []), []);

  const activeAlerts = useAlertsSlice((s) => s.alerts.reduce((n, a) => n + (a.status === 'active' ? 1 : 0), 0));

  return (
    <div className="flex h-full flex-none" data-testid="right-sidebar">
      {panel && (
        <section
          className={cx(
            'flex flex-col rounded-tl-[4px] bg-tv-bg max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:top-[42px] max-md:z-40 max-md:w-auto md:relative md:border-r md:border-tv-line',
            panel === 'objects' ? 'w-[330px]' : 'md:w-[var(--rp-w)]'
          )}
          style={{ '--rp-w': `${panelWidth + 1}px` } as React.CSSProperties}
          data-testid="right-panel"
          data-panel={panel}
        >
          {panel !== 'objects' && (
            <div
              className="tv-rp-grip max-md:hidden"
              data-testid="right-panel-grip"
              data-active={gripping || undefined}
              onPointerDown={startGrip}
            />
          )}
          <div className="flex flex-none border-b border-tv-line md:hidden">
            {PANELS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => p.onSelectPanel(tab.id)}
                data-testid={`panel-tab-${tab.id}`}
                className={cx(
                  'h-10 flex-1 text-[14px]',
                  panel === tab.id ? 'border-b-2 border-tv-accent text-tv-text' : 'text-tv-muted'
                )}
              >
                {tab.id === 'watchlist' ? 'Watchlist' : tab.id === 'alerts' ? 'Alerts' : tab.id === 'objects' ? 'Objects' : 'Details'}
              </button>
            ))}
          </div>
          {panel === 'watchlist' && (
            <>
              <WatchlistPanel activeSymbol={activeSymbol} onSelectSymbol={p.onSelectSymbol} onAddSymbol={p.onAddSymbol} onClose={close} />
              <DetailsPanel symbol={activeSymbol} />
            </>
          )}
          {panel === 'alerts' && (
            <AlertsPanel onCreateAlert={p.onCreateAlert} onEditAlert={p.onEditAlert} onSelectSymbol={p.onSelectSymbol} onClose={close} />
          )}
          {panel === 'details' && <DetailsPanel symbol={activeSymbol} standalone onClose={close} />}
          {panel === 'objects' && (
            <ObjectTree
              chartId={p.chartId}
              symbol={activeSymbol}
              interval={p.interval}
              indicators={p.indicators}
              onToggleIndicator={p.onToggleIndicator}
              onRemoveIndicator={p.onRemoveIndicator}
              onOpenIndicatorSettings={p.onOpenIndicatorSettings}
            />
          )}
        </section>
      )}
      <nav className="no-scrollbar flex w-[45px] flex-none flex-col items-center overflow-y-auto bg-tv-bg py-[2px] max-md:hidden" aria-label="Side panels">
        {RAIL_TOP.map((item) => {
          const active = item.panel !== undefined && panel === item.panel;
          return (
            <button
              key={item.icon}
              type="button"
              onClick={() => item.panel && p.onSelectPanel(active ? null : item.panel)}
              data-tip={item.label}
              data-tip-side="left"
              data-testid={item.panel ? `rail-${item.panel}` : undefined}
              aria-label={item.label}
              aria-pressed={item.panel ? active : undefined}
              data-active={active || undefined}
              className={cx('tv-rail-btn h-[44px] w-[44px] before:inset-x-[3px] before:inset-y-[4px]', !item.panel && 'cursor-default')}
            >
              <TvIcon name={item.icon} size={44} />
              {item.panel === 'alerts' && activeAlerts > 0 && (
                <span
                  className="absolute right-[5px] top-[6px] flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-[#ff9800] px-[3px] text-[10px] font-semibold leading-none text-black"
                  data-testid="rail-alerts-count"
                >
                  {activeAlerts}
                </span>
              )}
            </button>
          );
        })}
        <span className="min-h-2 flex-1" />
        {RAIL_BOTTOM.map((item) => (
          <span
            key={item.icon}
            className="tv-rail-btn h-[44px] w-[44px] flex-none"
            title={item.label}
            aria-hidden="true"
          >
            <TvIcon name={item.icon} size={44} />
          </span>
        ))}
      </nav>
    </div>
  );
};
