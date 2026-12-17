// The app itself. main.tsx loads this module once the person's setup is in localStorage (services/sync.ts): the
// stores below read their keys as they are loaded.
// Must stay first: a pending layout switch rewrites the saved state before the stores below read it.
import './services/layouts';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { chartRegistry } from './services/chartRegistry';
import { Watchlists } from './services/watchlists';
import { netEvents, netStatus, netTestPause, netTestResume } from './services/net';
import { toast } from './components/ui';
import { quoteHub } from './services/quotes';
import { isIntervalSupported } from './services/marketIntervals';
import { peekTvSymbol, pinTvQuote, setTvSession, tvDebug } from './services/tv';
import { chartSettings, type ChartSettings } from './lib/chartSettings';
import type { WatchColumn } from './services/watchlists';
import { extraSessionStart } from './shared/prepost';
import { peekLowerBars } from './chart/drawings/lowerBars';
import { localImages, syncLocalImages } from './services/content';
import { Derivatives, derivsCoinFor } from './services/derivatives';
import { OpenInterest } from './services/openInterest';
import { Sync, syncStore } from './services/sync';
import { startSyncApply } from './services/syncApply';

// A paused host or a spent request budget is said once, as a toast.
netEvents.notify = (message, kind) => toast(message, kind, 8000);

// Read-only view of the charts for scripts/ui-check.mjs and for debugging in the console.
(window as unknown as { __openview?: unknown }).__openview = {
  charts: () =>
    chartRegistry.getAll().map((c) => {
      const bars = c.getBars();
      return {
        id: c.id,
        symbol: c.symbol,
        interval: c.interval,
        bars: bars.length,
        last: bars.length > 0 ? bars[bars.length - 1] : null,
        liveUpdates: c.getLiveUpdateCount ? c.getLiveUpdateCount() : 0,
        ...(c.getState ? c.getState() : {}),
      };
    }),
  /** Bars of one chart as loaded (timestamps, OHLCV). */
  barsOf: (id: string) => chartRegistry.get(id)?.getBars() ?? [],
  /** The images this browser keeps for itself because the box did not take them, and sending them up. */
  localImages,
  syncLocalImages,
  /** Whether the main series of a chart is under a viewport point. */
  onSeries: (id: string, x: number, y: number) => chartRegistry.get(id)?.hitSeries?.(x, y) ?? false,
  /** The watchlist panel and its columns back at TradingView's defaults (TradingView has no gesture for this; ui-check leaves the widths as it found them). */
  resetWatchlistWidths: () => {
    Watchlists.resetColumnWidths();
    Watchlists.setPanelWidth(null);
  },
  /** The live quote of a symbol some part of the page watches (the chart watches its own). */
  quote: (id: string) => quoteHub.get(id) ?? null,
  /** Request budget per REST host: spent in the last minute, the budget, a pause in force. */
  net: netStatus,
  /** Pause a host as its 429 would (ui-check: nothing may leave for that host during the pause). */
  netPause: netTestPause,
  netResume: netTestResume,
  /** Whether a symbol can be drawn on an interval (natively or resampled). */
  intervalSupported: (id: string, interval: string) => isIntervalSupported(id, interval),
  /** TradingView's symbols this page watches through the box service, and the id of its stream there. */
  tv: tvDebug,
  /**
   * For the checks, a session at any hour without asking anyone: quote fields of the feed's own names laid over a
   * symbol's quote (`current_session`, `lp`, `rtc`, `rch`, `rchp`, `rtc_time`...), and a latest trade as Alpaca's
   * IEX feed would give it for that symbol ({ price, time in ms }). Null takes either away again.
   */
  pinTvQuote,
  pinExtTrade: (id: string, trade: { price: number; time: number } | null) => quoteHub.pinExtTrade(id, trade),
  /** For the checks, to leave things as they were found: one chart setting, one watchlist column, the session of TradingView's symbols. */
  setChartSetting: (group: keyof ChartSettings, key: string, value: unknown) =>
    chartSettings.update((s) => {
      (s[group] as unknown as Record<string, unknown>)[key] = value;
    }),
  setWatchlistColumn: (column: WatchColumn, on: boolean) => Watchlists.setColumn(column, on),
  setTvSession,
  /** When the pre-market or post-market of one of TradingView's symbols last began, ms (the hours of its own exchange). */
  extraSessionStart: (id: string, session: 'pre_market' | 'post_market') => extraSessionStart(session, peekTvSymbol(id), Date.now()),
  /** Compare / Add symbol: a compared symbol's bars, an indicator's plot values and scale, the recession bands. */
  compareBars: (id: string, symbol: string) => chartRegistry.get(id)?.compareBars?.(symbol) ?? [],
  plotValues: (id: string, inst: string, plot: string) => chartRegistry.get(id)?.plotValues?.(inst, plot) ?? [],
  indicatorScale: (id: string, inst: string) => chartRegistry.get(id)?.indicatorScale?.(inst) ?? null,
  bandRuns: (id: string, inst: string) => chartRegistry.get(id)?.bandRuns?.(inst) ?? [],
  secondAxisWidth: (id: string) => chartRegistry.get(id)?.secondAxisWidth?.() ?? 0,
  /** Liquidation heatmap: its value at a bar and a price, the open interest requests made so far, and forgetting the series kept. */
  liqAt: (id: string, index: number, price: number) => chartRegistry.get(id)?.liqAt?.(index, price) ?? null,
  liqColumn: (id: string, index: number) => chartRegistry.get(id)?.liqColumn?.(index) ?? null,
  /** Where a bar and a price of a chart's main pane are in the window. */
  pixelOf: (id: string, index: number, price: number) => chartRegistry.get(id)?.pixelOf?.(index, price) ?? null,
  oiCounts: OpenInterest.counts,
  oiForget: OpenInterest.forget,
  /** The details panel's derivatives block: what it asked and keeps, and when it reads next. */
  derivs: Derivatives.status,
  derivsCoin: derivsCoinFor,
  derivsAge: Derivatives.age,
  derivsForget: Derivatives.forget,
  /** The setup's sync with the box: what this browser holds of it, sending what waits now, asking for what others changed. */
  sync: Sync.debug,
  syncFlush: Sync.flush,
  syncPull: Sync.pull,
  /** The bars of another interval that drawings are computed from (a volume profile's one minute bars), as held now. */
  lowerBars: (symbol: string, interval: string) => peekLowerBars(symbol, interval),
};

// The box records the open interest of the Hyperliquid perps of the watchlists and charts.
OpenInterest.startWatch();

// What the account's other browsers change is taken into the stores of this page.
startSyncApply();
// A setup that does not fit on the box, or in this browser, is said once.
syncStore.subscribe(() => {
  const { notice } = syncStore.get();
  if (!notice) return;
  toast(notice, 'error', 12000);
  Sync.dismissNotice();
});

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
