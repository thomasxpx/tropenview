import { useWorkspaceEdits } from './components/useWorkspaceEdits';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TopToolbar } from './components/TopToolbar';
import { DrawingToolbar } from './components/DrawingToolbar';
import { drawingPrefs, magnetOf, useDrawingPrefs } from './chart/drawings/prefs';
import { Chart, GotoRequest, SettingsTab } from './components/Chart';
import { BottomBar } from './components/BottomBar';
import { RightSidebar } from './components/RightSidebar';
import { IndicatorsModal } from './components/IndicatorsModal';
import { IndicatorSettingsModal } from './components/IndicatorSettingsModal';
import { ChartSettingsModal } from './components/ChartSettingsModal';
import { SymbolSearchModal } from './components/SymbolSearchModal';
import { AlertsModal } from './components/AlertsModal';
import { ReplayBar } from './components/ReplayBar';
import { ShortcutsModal } from './components/ShortcutsModal';
import { AccountDialogs } from './components/AccountDialogs';
import { Sync } from './services/sync';
import { Spinner, toast, ToastHost, useLatest, useMediaQuery } from './components/ui';
import { ReplayEngine } from './services/replayEngine';
import { savedChartType, StorageService } from './services/storage';
import { Prefs } from './services/prefs';
import { activeList, listSymbols, seedDefaultList, Watchlists } from './services/watchlists';
import { A, ALT, KEY, MOD, SHIFT, chartKeysFree, hashOf, isNativeUIInteraction, keyCodeOf, overlayOpen, typedChar } from './lib/hotkeys';
import { activeLayout, LAYOUT_CHART_COUNT, Layouts, loadSync, saveSync, SyncOptions } from './services/layouts';
import { chartRegistry } from './services/chartRegistry';
import { describeSymbol } from './services/symbolMeta';
import { resolveInterval } from './services/marketIntervals';
import { sourceLabel, sourceOf } from './services/symbolIds';
import { resolveExpressionText, spreadFullName } from './services/spreads';
import { useQuote } from './services/quotes';
import { Alerts } from './services/alerts';
import { formatAlertNumber, type AlertRecord } from './shared/alerts.ts';
import { compareSymbol, COMPARE_TYPES, hasOwnPane, indicatorDef, newCompareInstance, newInstance, type CompareMode } from './lib/indicators';
import { peekTvSymbol, setTvSession, tvSessionChoices, tvSessionLabels, tvSessionStore, tvSymbolsVersion } from './services/tv';
import { useStore } from './lib/store';
import { intervalDef, rangePreset } from './lib/intervals';
import { chartSettings, useChartSettings } from './lib/chartSettings';
import { browserZone } from './lib/timezones';
import { formatPercent, formatPrice } from './lib/format';
import { copyChartImage, downloadChartImage, openChartImage, snapshotName, takeChartImage, type SnapshotAction } from './services/snapshot';
import type {
  ChartPanelConfig,
  ChartType,
  GridLayout,
  PriceScaleMode,
  RangeRequest,
  RightPanelId,
} from './types';
import { AddToWatchlistModal, IntervalDialog, ResetDialog } from './components/AppDialogs';
import { playAlertSound } from './lib/alertSound';
import { GRID, GRID_LAYOUTS } from './lib/gridLayouts';
import { expressionFromUrl, symbolFromUrl } from './lib/urlSymbol';

// The Price Action Gym still runs on klinecharts: loaded on demand, so the library stays out of the chart's bundle.
const TradingArena = React.lazy(() => import('./components/TradingArena').then((m) => ({ default: m.TradingArena })));

/** Browser tab title with the live price, like a charting platform does. */
const TitleSync: React.FC<{ symbol: string }> = ({ symbol }) => {
  const quote = useQuote(symbol);
  const ticker = describeSymbol(symbol).ticker;
  useEffect(() => {
    document.title = quote
      ? `${ticker} ${formatPrice(quote.price, quote.precision)} ${quote.changePct !== null ? formatPercent(quote.changePct) : ''} · OpenView`
      : `${ticker} · OpenView`;
  }, [ticker, quote]);
  return null;
};

const App: React.FC = () => {
  const [mode, setMode] = useState<'chart' | 'arena'>('chart');
  const isMobile = useMediaQuery('(max-width: 767px)');
  const settings = useChartSettings();

  // Charts
  const [panels, setPanels] = useState<ChartPanelConfig[]>(() => {
    const saved = Prefs.getPanels();
    // A symbol named in the address opens in the chart that was active, before anything is loaded for the old one.
    const symbol = symbolFromUrl();
    if (!symbol) return saved;
    const activeId = Prefs.getActiveChart();
    const target = saved.some((p) => p.id === activeId) ? activeId : saved[0]?.id;
    return saved.map((p) => (p.id === target ? { ...p, symbol, interval: resolveInterval(symbol, p.interval) } : p));
  });
  /** An expression named in the address, until the symbol lists have told what its symbols are. */
  const urlExpression = useRef(expressionFromUrl());
  useEffect(() => {
    // The address goes back to the plain one, so a reload opens what the browser saved.
    if (symbolFromUrl() || urlExpression.current) window.history.replaceState(null, '', window.location.pathname + window.location.hash);
  }, []);
  const [activeChartId, setActiveChartId] = useState(() => Prefs.getActiveChart());
  const [gridLayout, setGridLayout] = useState<GridLayout>(() => {
    const saved = StorageService.getGridLayout() as GridLayout;
    return GRID_LAYOUTS.includes(saved) ? saved : '1x1';
  });
  const [chartType, setChartType] = useState<ChartType>(savedChartType);
  const [favIntervals, setFavIntervals] = useState<string[]>(() => Prefs.getFavIntervals());
  const [customIntervals, setCustomIntervals] = useState<string[]>(() => Prefs.getCustomIntervals());
  const [rangeRequest, setRangeRequest] = useState<RangeRequest | null>(null);
  const [gotoRequest, setGotoRequest] = useState<GotoRequest | null>(null);
  const [sync, setSync] = useState<SyncOptions>(loadSync);

  // Indicators
  const [favIndicators, setFavIndicators] = useState<string[]>(() => Prefs.getFavIndicators());
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  const [chartSettingsOpen, setChartSettingsOpen] = useState<{ tab?: SettingsTab } | null>(null);

  // Drawing tools
  const [drawingsPanel, setDrawingsPanel] = useState(() => Prefs.getDrawingsPanel());
  const [activeDrawingTool, setActiveDrawingTool] = useState<string | null>(null);
  const drawPrefs = useDrawingPrefs();
  const [clearDrawingsTrigger, setClearDrawingsTrigger] = useState(0);

  // Right sidebar, watchlist, alerts
  const [rightPanel, setRightPanel] = useState<RightPanelId | null>(() => {
    if (window.matchMedia('(max-width: 767px)').matches) return null;
    const saved = Prefs.getRightPanel();
    return saved === 'details' ? 'watchlist' : saved;
  });
  const [alertDraft, setAlertDraft] = useState<{ symbol: string; price: number | null; editing?: AlertRecord } | null>(null);

  // Dialogs
  const [search, setSearch] = useState<{ mode: 'chart' | 'watchlist' | 'compare'; query: string; after?: string; select?: boolean } | null>(null);
  /** The symbol search of a chart: a spread comes with its whole expression in the field, selected, as on TradingView. */
  const openChartSearch = useCallback((symbol: string) => {
    const spread = sourceOf(symbol) === 'spread';
    setSearch({ mode: 'chart', query: spread ? spreadFullName(symbol) : '', select: spread });
  }, []);
  const [confirmReset, setConfirmReset] = useState(false);
  const [intervalInput, setIntervalInput] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** The main menu's "Show my code" and "Switch code…". */
  const [accountDialog, setAccountDialog] = useState<'show' | 'switch' | null>(null);
  const [addToList, setAddToList] = useState<string | null>(null);
  /** The focused chart of a grid fills the whole chart area (TradingView's "Toggle maximize chart"). */
  const [maximizedChart, setMaximizedChart] = useState(false);

  // Bar replay
  const replayEngineRef = useRef(new ReplayEngine());
  const [isReplaying, setIsReplaying] = useState(false);
  const [isPlaybackRunning, setIsPlaybackRunning] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState(1);
  const [currentBarPrice, setCurrentBarPrice] = useState(0);

  // Crosshair and scroll position shared across the grid
  const [syncedCrosshair, setSyncedCrosshair] = useState<{ time: number | null; price: number | null; sourceId: string } | null>(null);
  const [syncedTime, setSyncedTime] = useState<{ to: number; sourceId: string; nonce: number } | null>(null);

  const layout: GridLayout = isMobile ? '1x1' : gridLayout;
  const visiblePanels = panels.slice(0, LAYOUT_CHART_COUNT[layout] ?? 1);
  const activePanel = visiblePanels.find((p) => p.id === activeChartId) ?? visiblePanels[0];
  const activeId = activePanel.id;
  const activeSymbol = activePanel.symbol;
  const { indicators, setIndicators, openIndicatorSettings, indicatorSettings, preview, confirmIndicator, editPanel, selectType } =
    useWorkspaceEdits(activePanel, panels, setPanels, chartType, setChartType);
  const [autoById, setAutoById] = useState<Record<string, boolean>>({});
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; auto: boolean }>).detail;
      if (d) setAutoById((m) => (m[d.id] === d.auto ? m : { ...m, [d.id]: d.auto }));
    };
    window.addEventListener('openview:autoscale', on);
    return () => window.removeEventListener('openview:autoscale', on);
  }, []);
  const activeInterval = activePanel.interval;
  const multi = visiblePanels.length > 1;

  // --- persistence ----------------------------------------------------------
  // What another browser of the account changed (services/sync.ts) is taken into the lists this component holds.
  // The view of this window stays its own (its grid, the charts' symbols and intervals, the open panels): see
  // services/syncApply.ts.
  useEffect(
    () =>
      Sync.onRemote((keys) => {
        const take = <T,>(key: string, read: () => T, set: React.Dispatch<React.SetStateAction<T>>): void => {
          if (!keys.includes(key)) return;
          const next = read();
          set((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        };
        take('openview_fav_indicators', Prefs.getFavIndicators, setFavIndicators);
        take('openview_fav_intervals', Prefs.getFavIntervals, setFavIntervals);
        take('openview_custom_intervals', Prefs.getCustomIntervals, setCustomIntervals);
      }),
    []
  );
  useEffect(() => Prefs.setPanels(panels), [panels]);
  useEffect(() => Prefs.setActiveChart(activeChartId), [activeChartId]);
  useEffect(() => StorageService.setGridLayout(gridLayout), [gridLayout]);
  useEffect(() => StorageService.setChartType(chartType), [chartType]);
  useEffect(() => Prefs.setFavIntervals(favIntervals), [favIntervals]);
  useEffect(() => Prefs.setCustomIntervals(customIntervals), [customIntervals]);
  useEffect(() => Prefs.setFavIndicators(favIndicators), [favIndicators]);
  useEffect(() => Prefs.setDrawingsPanel(drawingsPanel), [drawingsPanel]);
  useEffect(() => saveSync(sync), [sync]);
  // Layouts: with autosave the saved copy follows the working state, without it the toolbar shows "Save".
  useEffect(() => {
    const timer = window.setInterval(() => Layouts.tick(), 1500);
    const onHide = () => Layouts.tick();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', onHide);
    };
  }, []);
  useEffect(() => {
    if (!isMobile) Prefs.setRightPanel(rightPanel);
  }, [rightPanel, isMobile]);

  // The time zone used to be a separate "UTC / local" switch: carry "local" over once.
  useEffect(() => {
    try {
      if (Prefs.getLegacyTimezone() === 'local' && !localStorage.getItem('openview_chart_settings_v1')) {
        chartSettings.update((s) => {
          s.symbol.timezone = browserZone();
        });
      }
    } catch {
      /* storage unavailable */
    }
  }, []);

  // --- symbols and intervals ------------------------------------------------
  const syncRef = useLatest(sync);
  const gridIdsRef = useLatest(multi ? visiblePanels.map((p) => p.id) : []);

  /** With "Sync in layout: Symbol" every chart of the grid follows; each keeps an interval its source has. */
  const handleSelectSymbol = useCallback(
    (symbol: string) => {
      const interval = resolveInterval(symbol, activeInterval);
      if (interval !== activeInterval) {
        toast(
          `${sourceLabel(sourceOf(symbol))} has no ${intervalDef(activeInterval).label} bars. Switched to ${intervalDef(interval).label}.`
        );
      }
      const all = syncRef.current.symbol ? gridIdsRef.current : [];
      setPanels((prev) =>
        prev.map((p) => {
          if (p.id === activeId) return { ...p, symbol, interval };
          if (all.includes(p.id)) return { ...p, symbol, interval: resolveInterval(symbol, p.interval) };
          return p;
        })
      );
      setRangeRequest(null);
    },
    [activeId, activeInterval, syncRef, gridIdsRef]
  );

  useEffect(() => {
    const text = urlExpression.current;
    if (!text) return;
    urlExpression.current = null;
    void resolveExpressionText(text).then((made) => {
      if (made.ok) handleSelectSymbol(made.id);
      else toast(`Invalid symbol: ${made.error}`, 'error');
    });
    // Once, with the callback of the first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectInterval = useCallback(
    (interval: string) => {
      const all = syncRef.current.interval ? gridIdsRef.current : [];
      setPanels((prev) => prev.map((p) => (p.id === activeId || all.includes(p.id) ? { ...p, interval: resolveInterval(p.symbol, interval) } : p)));
      setRangeRequest(null);
    },
    [activeId, syncRef, gridIdsRef]
  );

  const handleSelectRange = (presetId: string) => {
    const preset = rangePreset(presetId);
    if (!preset) return;
    const all = sync.dateRange && multi;
    setPanels((prev) =>
      prev.map((p) => (p.id === activeId || (all && gridIdsRef.current.includes(p.id)) ? { ...p, interval: resolveInterval(p.symbol, preset.interval) } : p))
    );
    setRangeRequest({ panelId: all ? '*' : activeId, preset: presetId, nonce: Date.now() });
  };

  /** A sync switch of the layout menu. Turning symbol or interval on brings the other charts in line at once, as TradingView does. */
  const toggleSync = (key: keyof SyncOptions) => {
    const on = !sync[key];
    setSync((prev) => ({ ...prev, [key]: on }));
    if (!on || !multi) return;
    const ids = visiblePanels.map((p) => p.id);
    if (key === 'symbol') {
      setPanels((prev) => prev.map((p) => (ids.includes(p.id) && p.id !== activeId ? { ...p, symbol: activeSymbol, interval: resolveInterval(activeSymbol, p.interval) } : p)));
    } else if (key === 'interval') {
      setPanels((prev) => prev.map((p) => (ids.includes(p.id) && p.id !== activeId ? { ...p, interval: resolveInterval(p.symbol, activeInterval) } : p)));
    }
  };

  const toggleFavInterval = (interval: string) =>
    setFavIntervals((prev) => (prev.includes(interval) ? prev.filter((v) => v !== interval) : [...prev, interval]));

  // --- indicators -----------------------------------------------------------
  const addIndicator = (type: string) => {
    const def = indicatorDef(type);
    const inst = newInstance(type, indicators);
    if (!def) return;
    if (!inst) {
      toast(`${def.name} is already on the chart.`);
      return;
    }
    setIndicators((prev) => (prev.some((i) => i.id === inst.id) ? prev : [...prev, inst]));
  };
  const removeIndicator = useCallback((id: string) => setIndicators((prev) => prev.filter((i) => i.id !== id)), [setIndicators]);
  /** A pane separator was dragged: the panes it resized keep their share of the chart with their indicator (paneModel.ts). */
  const pinPaneShares = useCallback(
    (shares: Record<string, number>) =>
      setIndicators((prev) => (prev.some((i) => shares[i.id] !== undefined && shares[i.id] !== i.paneShare) ? prev.map((i) => (shares[i.id] !== undefined ? { ...i, paneShare: shares[i.id] } : i)) : prev)),
    [setIndicators]
  );

  // --- TradingView's session button (regular / extended trading hours) --------
  const tvSessionPref = useStore(tvSessionStore);
  const tvFacts = useStore(tvSymbolsVersion);
  const sessionChoices = useMemo(
    () => tvSessionChoices(activeSymbol, activeInterval).map((id) => ({ id, ...tvSessionLabels(activeSymbol, id) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeSymbol, activeInterval, tvFacts]
  );

  // --- Compare / Add symbol ---------------------------------------------------
  const comparedSymbols = useMemo(() => [...new Set(indicators.map(compareSymbol).filter((s): s is string => !!s))], [indicators]);
  /**
   * TradingView's three ways to add a symbol to the chart. "Same % scale" puts it on the main symbol's price scale
   * and turns that scale to percent, except between two yields, which share their scale as it is (TradingView's
   * `comparableOnSameScale`).
   */
  const addCompare = useCallback(
    (symbol: string, how: CompareMode) => {
      setIndicators((prev) => (prev.some((i) => i.type === COMPARE_TYPES[how] && compareSymbol(i) === symbol) ? prev : [...prev, newCompareInstance(symbol, how, prev)]));
      const isYield = (id: string) => !!peekTvSymbol(id)?.typespecs?.includes('yield');
      if (how === 'percent' && !(isYield(symbol) && isYield(activeSymbolRef.current))) setPanels((prev) => prev.map((x) => (x.scale === 'percent' ? x : { ...x, scale: 'percent' })));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- activeSymbolRef is a ref that never changes, declared further down: the list is read before it exists
    [setIndicators]
  );
  const removeCompare = useCallback((symbol: string) => setIndicators((prev) => prev.filter((i) => compareSymbol(i) !== symbol)), [setIndicators]);
  // The last symbol on the percent scale is gone: the scale is a price scale again, as on TradingView.
  const comparesPercent = indicators.some((i) => i.type === COMPARE_TYPES.percent);
  const comparedPercent = useRef(comparesPercent);
  useEffect(() => {
    if (comparedPercent.current && !comparesPercent) setPanels((prev) => prev.map((x) => (x.scale === 'percent' ? { ...x, scale: 'normal' } : x)));
    comparedPercent.current = comparesPercent;
  }, [comparesPercent]);
  const toggleIndicator = useCallback(
    (id: string) => setIndicators((prev) => prev.map((i) => (i.id === id ? { ...i, visible: !i.visible } : i))),
    [setIndicators]
  );
  /** Swap a sub-pane indicator with the previous / next one that has its own pane. */
  const moveIndicator = useCallback((id: string, direction: -1 | 1) => {
    setIndicators((prev) => {
      const subs = prev.filter(hasOwnPane);
      const at = subs.findIndex((i) => i.id === id);
      const other = subs[at + direction];
      if (at < 0 || !other) return prev;
      const a = prev.findIndex((i) => i.id === id);
      const b = prev.findIndex((i) => i.id === other.id);
      const next = [...prev];
      [next[a], next[b]] = [next[b], next[a]];
      return next;
    });
  }, [setIndicators]);
  // --- watchlist ------------------------------------------------------------
  // First run: the busiest Hyperliquid perps and the HIP-3 equities join the default list.
  useEffect(() => {
    void seedDefaultList();
  }, []);

  // --- alerts ---------------------------------------------------------------
  // The alerts live in the service on the box (server/alerts), which watches the prices and sends the Telegram
  // messages. This tab hears of every trigger over the service's event stream: a notice and a sound, as before.
  useEffect(() => {
    Alerts.start();
    const offFired = Alerts.onFired((entry) => {
      playAlertSound();
      const text = `${entry.name || entry.description} — now ${formatAlertNumber(entry.price, entry.precision)}`;
      toast(`Alert: ${text}`, 'alert', 12000);
      try {
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification(`Alert: ${entry.ticker}`, { body: text });
        }
      } catch {
        /* notifications need a secure context */
      }
    });
    const offMigrated = Alerts.onMigrated((count) =>
      toast(`${count} alert${count === 1 ? '' : 's'} saved in this browser moved to the alerts service on the box.`, 'info', 8000)
    );
    return () => {
      offFired();
      offMigrated();
    };
  }, []);

  const onAlertSaved = (record: AlertRecord, created: boolean) => {
    toast(created ? `Alert created on ${record.ticker}.` : `Alert on ${record.ticker} saved.`);
    if (!isMobile) setRightPanel('alerts');
    try {
      if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
    } catch {
      /* notifications need a secure context */
    }
  };

  // --- replay ---------------------------------------------------------------
  useEffect(() => {
    return replayEngineRef.current.subscribe((event) => {
      setIsPlaybackRunning(replayEngineRef.current.isPlaying);
      if (event.currentBar) setCurrentBarPrice(event.currentBar.close);
    });
  }, []);

  const handleToggleReplay = useCallback(() => {
    const engine = replayEngineRef.current;
    if (isReplaying) {
      engine.stop();
      setIsReplaying(false);
      setIsPlaybackRunning(false);
      return;
    }
    if (engine.getBarsCount() === 0) {
      toast('Wait for the chart to load before starting a replay.');
      return;
    }
    setIsReplaying(true);
    setIsPlaybackRunning(false);
    if (!engine.isReplaying) engine.startReplay();
  }, [isReplaying]);

  const handleTogglePlay = useCallback(() => {
    const engine = replayEngineRef.current;
    if (engine.isPlaying) engine.pause();
    else engine.play();
  }, []);

  const modalOpen =
    !!search || indicatorsOpen || !!indicatorSettings || !!alertDraft || confirmReset || !!chartSettingsOpen || intervalInput !== null || shortcutsOpen || !!addToList;
  const modalOpenRef = useLatest(modalOpen);
  const toolRef = useLatest(activeDrawingTool);
  const replayingRef = useLatest(isReplaying);
  const activeSymbolRef = useLatest(activeSymbol);

  const activeIdRef = useLatest(activeId);
  const panelIdsRef = useLatest(visiblePanels.map((p) => p.id));
  const actionsRef = useLatest({
    snapshot: (action: SnapshotAction) => handleSnapshot(action),
    fullscreen: () => handleFullscreen(),
    selectSymbol: (symbol: string) => handleSelectSymbol(symbol),
  });

  // The main menu's "Keyboard shortcuts" row.
  useEffect(() => {
    const open = () => setShortcutsOpen(true);
    window.addEventListener('openview:shortcuts', open);
    return () => window.removeEventListener('openview:shortcuts', open);
  }, []);
  // And its "Show my code" and "Switch code…" rows.
  useEffect(() => {
    const show = () => setAccountDialog('show');
    const change = () => setAccountDialog('switch');
    window.addEventListener('openview:show-code', show);
    window.addEventListener('openview:switch-code', change);
    return () => {
      window.removeEventListener('openview:show-code', show);
      window.removeEventListener('openview:switch-code', change);
    };
  }, []);

  // A single chart cannot be maximized, and a maximized one goes back when the grid changes.
  useEffect(() => {
    setMaximizedChart(false);
  }, [layout]);

  /**
   * Keyboard, TradingView's shortcuts (ref/tv/code/shortcuts-parity.md). One dispatcher: the focused chart reads the
   * key first (its drawings, then scrolling and zoom), the app's shortcuts follow, and what is left is typing: a digit
   * opens the interval box, any other character the symbol search.
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || mode !== 'chart') return;
      const hash = hashOf(e);
      const key = keyCodeOf(e);
      // Ctrl + S saves the layout wherever the focus is (and keeps the browser's "save page" away).
      if (hash === MOD + A('s')) {
        e.preventDefault();
        Layouts.save();
        toast(`Layout "${activeLayout().name}" saved.`);
        return;
      }
      // A key that belongs to the focused field or button is never a shortcut, and an open dialog or menu owns the rest.
      if (isNativeUIInteraction(e) || modalOpenRef.current || overlayOpen()) return;
      const used = () => e.preventDefault();

      const arrow = key >= KEY.left && key <= KEY.down;
      if ((!arrow || chartKeysFree(e)) && chartRegistry.get(activeIdRef.current)?.handleKey?.(e)) return used();

      // Replay, TradingView's keys: Shift + ↓ plays or pauses, Shift + → steps one bar (the key may repeat).
      if (replayingRef.current) {
        if (hash === SHIFT + KEY.down) {
          if (!e.repeat) handleTogglePlay();
          return used();
        }
        if (hash === SHIFT + KEY.right) {
          replayEngineRef.current.stepForward();
          return used();
        }
      }
      if (e.repeat) return;
      if (hash === KEY.esc) {
        if (toolRef.current) setActiveDrawingTool(null);
        else if (replayingRef.current) handleToggleReplay();
        else return;
        return used();
      }

      const ids = panelIdsRef.current;
      if (hash === MOD + KEY.slash) setShortcutsOpen(true);
      // "Quick search" (TradingView's Ctrl / ⌘ + K): OpenView's quick search is the symbol search, as its toolbar button.
      else if (hash === MOD + A('k')) openChartSearch(activeSymbolRef.current);
      else if (hash === ALT + A('a')) setAlertDraft({ symbol: activeSymbolRef.current, price: null });
      else if (hash === ALT + A('g')) window.dispatchEvent(new Event('openview:go-to'));
      else if (hash === ALT + A('d')) {
        setRightPanel('objects');
        window.setTimeout(() => window.dispatchEvent(new Event('openview:data-window')), 0);
      } else if (hash === ALT + A('w')) {
        // "Add symbol to active watchlist"
        const symbol = activeSymbolRef.current;
        const added = Watchlists.addSymbol(symbol);
        toast(added === 'added' ? `${describeSymbol(symbol).ticker} added to ${activeList().name}.` : `${describeSymbol(symbol).ticker} is already in ${activeList().name}.`);
      } else if (hash === MOD + ALT + A('w')) setAddToList(activeSymbolRef.current);
      else if (hash === MOD + ALT + A('h')) drawingPrefs.set({ hideAll: !drawingPrefs.get().hideAll });
      else if (hash === MOD + ALT + A('s')) actionsRef.current.snapshot('download');
      else if (hash === MOD + SHIFT + A('s')) actionsRef.current.snapshot('copy');
      else if (hash === ALT + A('s')) actionsRef.current.snapshot('link');
      else if (hash === SHIFT + A('f')) actionsRef.current.fullscreen();
      else if (hash === ALT + KEY.enter && ids.length > 1) setMaximizedChart((v) => !v);
      else if ((hash === KEY.tab || hash === SHIFT + KEY.tab) && ids.length > 1 && !replayingRef.current) {
        // Tab walks the charts of the grid, Shift + Tab backwards.
        const at = Math.max(0, ids.indexOf(activeIdRef.current));
        setActiveChartId(ids[(at + (hash === KEY.tab ? 1 : ids.length - 1)) % ids.length]);
        setRangeRequest(null);
      } else if ((hash === KEY.down || hash === KEY.space || hash === KEY.up || hash === SHIFT + KEY.space) && chartKeysFree(e)) {
        // The next or the previous symbol of the watchlist, round the ends (TradingView's activeSymbolListNavigator).
        const rows = Array.from(document.querySelectorAll('[data-testid="watchlist"] [data-testid="wl-row"]'), (row) => row.getAttribute('data-symbol') || '');
        const symbols = (rows.length > 0 ? rows : listSymbols(activeList())).filter(Boolean);
        if (symbols.length === 0) return;
        const at = symbols.indexOf(activeSymbolRef.current);
        const forward = hash === KEY.down || hash === KEY.space;
        const next = forward ? (at + 1) % symbols.length : at < 0 ? symbols.length - 1 : (at + symbols.length - 1) % symbols.length;
        actionsRef.current.selectSymbol(symbols[next]);
      } else {
        // Typing. "/" opens the indicators, "." the layouts and "," the interval box under any keyboard layout.
        const ch = typedChar(e);
        if (ch === null) return;
        if (ch === '/') setIndicatorsOpen(true);
        else if (ch === '.') window.dispatchEvent(new Event('openview:open-layouts'));
        else if (ch === ',') setIntervalInput('');
        else if (/^[1-9]$/.test(ch)) setIntervalInput(ch);
        else setSearch({ mode: 'chart', query: ch.toUpperCase() });
      }
      used();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, handleTogglePlay, handleToggleReplay, modalOpenRef, replayingRef, toolRef, activeSymbolRef, activeIdRef, panelIdsRef, actionsRef, openChartSearch]);

  // --- misc actions ---------------------------------------------------------
  const handleCrosshairMove = useCallback((time: number | null, price: number | null, sourceId: string) => {
    setSyncedCrosshair({ time, price, sourceId });
  }, []);

  // "Sync in layout: Time": the focused chart's right-edge time goes to the others, once per frame.
  const viewTimeRef = useRef<{ to: number; sourceId: string } | null>(null);
  const viewTimeRaf = useRef(0);
  const handleViewTime = useCallback((to: number, sourceId: string) => {
    viewTimeRef.current = { to, sourceId };
    if (viewTimeRaf.current) return;
    viewTimeRaf.current = requestAnimationFrame(() => {
      viewTimeRaf.current = 0;
      const last = viewTimeRef.current;
      if (last) setSyncedTime({ ...last, nonce: performance.now() });
    });
  }, []);

  /** The camera menu and its shortcuts (TradingView's "Chart snapshot" menu, 23454 module 795229). */
  const handleSnapshot = (action: SnapshotAction) => {
    if (action === 'link' || action === 'post') {
      toast(`${action === 'link' ? 'Copy link' : 'Post image'} is not available in OpenView: it needs TradingView's snapshot server.`);
      return;
    }
    const canvas = takeChartImage();
    if (!canvas) {
      toast('The snapshot could not be taken.', 'error');
      return;
    }
    const image = { canvas, name: snapshotName(describeSymbol(activeSymbol).ticker, new Date()) };
    try {
      if (action === 'download') downloadChartImage(image);
      else if (action === 'tab') openChartImage(image);
      else void copyChartImage(image).then((done) => done === 'copied' && toast('Chart image copied to clipboard'));
    } catch (err) {
      // A picture from another site without permission makes the browser refuse to export the image.
      console.warn('Snapshot failed', err);
      toast('The snapshot could not be taken.', 'error');
    }
  };

  const handleFullscreen = () => {
    try {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen().catch(() => toast('Fullscreen is not available here.', 'error'));
    } catch {
      toast('Fullscreen is not available here.', 'error');
    }
  };

  const focusPanel = (id: string) => {
    if (id !== activeId && !isReplaying) {
      setActiveChartId(id);
      setRangeRequest(null);
    }
  };

  if (mode === 'arena') {
    return (
      <Suspense
        fallback={
          <div className="flex h-dvh w-full items-center justify-center bg-tv-bg">
            <Spinner />
          </div>
        }
      >
        <TradingArena onBackToLobby={() => setMode('chart')} />
      </Suspense>
    );
  }

  return (
    <div className="flex h-dvh w-full select-none flex-col gap-1 overflow-hidden bg-tv-line text-tv-dim" data-testid="app">
      <TitleSync symbol={activeSymbol} />
      <TopToolbar
        isMobile={isMobile}
        symbol={activeSymbol}
        onOpenSymbolSearch={() => openChartSearch(activeSymbol)}
        onOpenCompare={() => setSearch({ mode: 'compare', query: '' })}
        interval={activeInterval}
        onSelectInterval={handleSelectInterval}
        favIntervals={favIntervals}
        onToggleFavInterval={toggleFavInterval}
        customIntervals={customIntervals}
        onChangeCustomIntervals={setCustomIntervals}
        chartType={chartType}
        onSelectChartType={selectType}
        onOpenIndicators={() => setIndicatorsOpen(true)}
        favIndicators={favIndicators}
        onAddIndicator={addIndicator}
        gridLayout={gridLayout}
        onSelectGridLayout={setGridLayout}
        sync={sync}
        onToggleSync={toggleSync}
        activeChartId={activeId}
        isReplaying={isReplaying}
        onToggleReplay={handleToggleReplay}
        onOpenAlerts={() => setAlertDraft({ symbol: activeSymbol, price: null })}
        watchlistOpen={rightPanel !== null}
        onToggleWatchlist={() => setRightPanel((p) => (p ? null : 'watchlist'))}
        onOpenGym={() => setMode('arena')}
        onSnapshot={handleSnapshot}
        onFullscreen={handleFullscreen}
        onResetAll={() => setConfirmReset(true)}
        onOpenSettings={() => setChartSettingsOpen({})}
        drawingsPanel={drawingsPanel}
        onToggleDrawingsPanel={() => setDrawingsPanel((v) => !v)}
      />

      <div className="flex min-h-0 flex-1 gap-1">
        {drawingsPanel && (
          <DrawingToolbar
            chartId={activeId}
            activeTool={activeDrawingTool}
            onSelectTool={setActiveDrawingTool}
            onClearDrawings={() => setClearDrawingsTrigger(Date.now())}
            indicatorCount={indicators.length}
            indicatorsHidden={indicators.length > 0 && indicators.every((i) => !i.visible)}
            onToggleIndicatorsHidden={() =>
              setIndicators((prev) => {
                const hidden = prev.length > 0 && prev.every((i) => !i.visible);
                return prev.map((i) => ({ ...i, visible: hidden }));
              })
            }
            onRemoveIndicators={() => setIndicators([])}
            onZoomIn={() => chartRegistry.get(activeId)?.zoom?.(1.25)}
          />
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <main className="relative min-h-0 flex-1">
            <div
              className="grid h-full w-full gap-1"
              style={{
                gridTemplateColumns: `repeat(${GRID[layout].cols}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${GRID[layout].rows}, minmax(0, 1fr))`,
              }}
              data-testid="chart-grid"
              data-layout={layout}
            >
              {visiblePanels.map((p, idx) => {
                const focused = p.id === activeId;
                return (
                  <div
                    key={p.id}
                    onMouseDownCapture={() => focusPanel(p.id)}
                    onTouchStartCapture={() => focusPanel(p.id)}
                    onClickCapture={(e) => {
                      // Alt + click maximizes the chart of a grid, and puts it back (TradingView's "Toggle maximize chart").
                      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !multi) return;
                      e.stopPropagation();
                      setMaximizedChart((v) => !v);
                    }}
                    className={multi && maximizedChart && focused ? 'absolute inset-0 z-[15] overflow-hidden bg-tv-bg' : 'relative min-h-0 min-w-0 overflow-hidden bg-tv-bg'}
                    style={multi && maximizedChart && focused ? undefined : { gridArea: GRID[layout].cells?.[idx] }}
                    data-testid="chart-panel"
                    data-focused={focused ? 'true' : 'false'}
                    data-maximized={multi && maximizedChart && focused ? 'true' : undefined}
                  >
                    <Chart
                      id={p.id}
                      symbol={p.symbol}
                      interval={p.interval}
                      chartType={chartType}
                      scale={p.scale ?? 'normal'}
                      focused={focused}
                      compact={isMobile || multi}
                      multi={multi}
                      activeDrawingTool={focused ? activeDrawingTool : null}
                      magnet={magnetOf(drawPrefs)}
                      cursor={drawPrefs.cursor}
                      keepDrawing={drawPrefs.keep}
                      drawingsLocked={drawPrefs.lockAll}
                      drawingsHidden={drawPrefs.hideAll}
                      onDrawingDone={() => setActiveDrawingTool(null)}
                      onPickTool={(tool) => setActiveDrawingTool(tool)}
                      indicators={indicators}
                      onRemoveIndicator={removeIndicator}
                      onToggleIndicator={toggleIndicator}
                      onOpenIndicatorSettings={openIndicatorSettings}
                      onMoveIndicator={moveIndicator}
                      replayEngine={replayEngineRef.current}
                      isReplayActive={isReplaying && focused}
                      onViewTime={multi && sync.time && focused ? handleViewTime : undefined}
                      externalViewTime={multi && sync.time && syncedTime && syncedTime.sourceId !== p.id ? syncedTime : null}
                      onCrosshairMove={multi && sync.crosshair ? handleCrosshairMove : undefined}
                      externalCrosshair={
                        multi && sync.crosshair && syncedCrosshair && syncedCrosshair.sourceId !== p.id
                          ? syncedCrosshair
                          : multi
                            ? null
                            : undefined
                      }
                      // Only the replay bar shows this price: outside a replay a state here would render the whole app on every tick.
                      onPriceUpdate={focused && isReplaying ? setCurrentBarPrice : undefined}
                      clearDrawingsTrigger={focused ? clearDrawingsTrigger : 0}
                      rangeRequest={rangeRequest}
                      gotoRequest={gotoRequest}
                      onOpenSymbolSearch={() => {
                        focusPanel(p.id);
                        openChartSearch(p.symbol);
                      }}
                      onOpenIntervalDialog={() => {
                        focusPanel(p.id);
                        setIntervalInput('');
                      }}
                      onOpenIndicators={() => {
                        focusPanel(p.id);
                        setIndicatorsOpen(true);
                      }}
                      hidden={!!p.hidden}
                      onToggleHidden={() => editPanel(p, 'hidden', !p.hidden)}
                      mainOrder={p.mainOrder}
                      onMainOrder={(index) => editPanel(p, 'mainOrder', index)}
                      onPaneShares={pinPaneShares}
                      onCreateAlert={(price) => setAlertDraft({ symbol: p.symbol, price })}
                      onRemoveAllIndicators={() => setIndicators([])}
                      onOpenSettings={(tab) => setChartSettingsOpen({ tab })}
                      onSelectScale={(scale: PriceScaleMode) => editPanel(p, 'scale', scale)}
                      onOpenObjectTree={() => setRightPanel('objects')}
                    />
                    {multi && focused && (
                      <div className="pointer-events-none absolute inset-0 z-20 border border-tv-accent" data-testid="focus-frame" />
                    )}
                  </div>
                );
              })}
            </div>

            {isReplaying && (
              <ReplayBar
                isPlaying={isPlaybackRunning}
                onTogglePlay={handleTogglePlay}
                onStepForward={() => replayEngineRef.current.stepForward()}
                onStepBackward={() => replayEngineRef.current.stepBackward()}
                speed={replaySpeed}
                onSelectSpeed={(speed) => {
                  setReplaySpeed(speed);
                  replayEngineRef.current.setSpeed(speed);
                }}
                onExitReplay={handleToggleReplay}
                currentBarPrice={currentBarPrice}
              />
            )}
          </main>

          <BottomBar
            isMobile={isMobile}
            onSelectRange={handleSelectRange}
            onGoTo={(time) => setGotoRequest({ panelId: activeId, time, nonce: Date.now() })}
            timezone={settings.symbol.timezone}
            onSelectTimezone={(zone) =>
              chartSettings.update((s) => {
                s.symbol.timezone = zone;
              })
            }
            sessions={sessionChoices}
            session={tvSessionPref}
            onSelectSession={(id) => setTvSession(id === 'extended' ? 'extended' : 'regular')}
            scale={activePanel.scale ?? 'normal'}
            onSelectScale={(scale) => editPanel(activePanel, 'scale', scale)}
            autoScale={autoById[activeId] ?? true}
            onToggleAuto={() => window.dispatchEvent(new CustomEvent('openview:toggle-autoscale', { detail: { id: activeId } }))}
          />
        </div>

        <RightSidebar
          panel={rightPanel}
          onSelectPanel={setRightPanel}
          activeSymbol={activeSymbol}
          onSelectSymbol={(symbol) => {
            handleSelectSymbol(symbol);
            if (isMobile) setRightPanel(null);
          }}
          onAddSymbol={(after) => setSearch({ mode: 'watchlist', query: '', after })}
          onCreateAlert={() => setAlertDraft({ symbol: activeSymbol, price: null })}
          onEditAlert={(alert) => setAlertDraft({ symbol: alert.symbol, price: null, editing: alert })}
          chartId={activeId}
          interval={panels.find((x) => x.id === activeId)?.interval ?? '1d'}
          indicators={indicators}
          onToggleIndicator={toggleIndicator}
          onRemoveIndicator={removeIndicator}
          onOpenIndicatorSettings={openIndicatorSettings}
        />
      </div>

      <SymbolSearchModal
        open={!!search}
        onClose={() => setSearch(null)}
        mode={search?.mode ?? 'chart'}
        after={search?.after}
        initialQuery={search?.query ?? ''}
        selectQuery={search?.select}
        currentSymbol={activeSymbol}
        onSelect={handleSelectSymbol}
        compared={comparedSymbols}
        onCompare={addCompare}
        onUncompare={removeCompare}
      />

      <IndicatorsModal
        isOpen={indicatorsOpen}
        onClose={() => setIndicatorsOpen(false)}
        activeTypes={indicators.map((i) => i.type)}
        onAdd={addIndicator}
        favourites={favIndicators}
        onToggleFavourite={(type) =>
          setFavIndicators((prev) => (prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]))
        }
        source={sourceOf(activeSymbol)}
      />

      {indicatorSettings && (
        <IndicatorSettingsModal key={indicatorSettings.id} instance={indicatorSettings} onChange={preview}
          onOk={confirmIndicator} onCancel={() => preview(null)} />
      )}

      {chartSettingsOpen && (
        <ChartSettingsModal initialTab={chartSettingsOpen.tab} chartType={chartType} symbol={activeSymbol} interval={activeInterval} onClose={() => setChartSettingsOpen(null)} />
      )}

      <AlertsModal
        isOpen={!!alertDraft}
        onClose={() => setAlertDraft(null)}
        symbol={alertDraft?.symbol ?? activeSymbol}
        interval={visiblePanels.find((p) => p.symbol === alertDraft?.symbol)?.interval ?? activeInterval}
        initialPrice={alertDraft?.price ?? null}
        editing={alertDraft?.editing ?? null}
        onSaved={onAlertSaved}
      />

      {intervalInput !== null && (
        <IntervalDialog text={intervalInput} symbol={activeSymbol} onText={setIntervalInput} onPick={handleSelectInterval} onClose={() => setIntervalInput(null)} />
      )}

      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}
      <AccountDialogs open={accountDialog} onClose={() => setAccountDialog(null)} />

      {addToList && <AddToWatchlistModal symbol={addToList} onClose={() => setAddToList(null)} />}

      {confirmReset && <ResetDialog onClose={() => setConfirmReset(false)} />}

      <ToastHost />
    </div>
  );
};

export default App;
