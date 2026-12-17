import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEventParams, Time } from 'lightweight-charts';
import type { KLineBar } from '../services/binance';
import { historyFor } from '../chart/history';
import { ChartSession } from '../chart/chartSession';
import { MarketData } from '../services/market';
import { describeSymbol, useSymbolMetaVersion } from '../services/symbolMeta';
import { sourceOf } from '../services/symbolIds';
import { netRetryDelay } from '../services/net';
import { quoteHub } from '../services/quotes';
import { loadRecessions, peekTvSymbol, tvSessionOf, tvSessionStore, tvSymbolsVersion } from '../services/tv';
import { useStore } from '../lib/store';
import { VolumeProfileCalculator, VolumeProfileResult } from '../services/volumeProfile';
import { VolumeProfileOverlay } from './VolumeProfileOverlay';
import { SMCCalculator, SMCResult } from '../services/smc';
import { SmcOverlay } from './SmcOverlay';
import { SupplyDemandCalculator, ZonesAnalysisResult } from '../services/supplyDemand';
import { ZonesOverlay } from './ZonesOverlay';
import { CipherACalculator, CipherAResult } from '../services/cipherA';
import { CipherAOverlay } from './CipherAOverlay';
import { KillzonesCalculator, KillzonesResult } from '../services/killzones';
import { KillzonesOverlay } from './KillzonesOverlay';
import { AnchoredVwapCalculator, AnchoredVwapResult } from '../services/anchoredVwap';
import { VwapOverlay } from './VwapOverlay';
import { OpenInterest, oiSourceFor, type OiSeries } from '../services/openInterest';
import { alignOi, buildLiqField, formatSpan } from '../shared/liqmap';
import { oiPeriodFor } from '../shared/oi';
import { extraHoursRowsEnabled, extraHoursVisibleOn, prePostBackgroundsOn, prePostHours, sessionKindAt } from '../shared/prepost';
import { HtfLevelsCalculator, HtfLevelsResult } from '../services/htfLevels';
import { HtfLevelsOverlay } from './HtfLevelsOverlay';
import { NakedPocCalculator, NakedPocResult } from '../services/nakedPoc';
import { NakedPocOverlay } from './NakedPocOverlay';
import { FrvpOverlay } from './FrvpOverlay';
import { SessionVolumeCalculator, SessionVolumeResult } from '../services/sessionVolume';
import { SessionVolumeOverlay } from './SessionVolumeOverlay';
import { ReplayEngine } from '../services/replayEngine';
import { chartRegistry } from '../services/chartRegistry';
import { A, ALT, KEY, MOD, SHIFT, hashOf, isMacKeyboard, keyCodeOf } from '../lib/hotkeys';
import { ChartEngine } from '../chart/engine';
import type { HeatmapInfo } from '../chart/engine/indicators';
import { createOverlayChart } from '../chart/compat';
import { DrawingController } from '../chart/drawings/controller';
import { drawingHub } from '../chart/drawings/hub';
import { drawingPrefs } from '../chart/drawings/prefs';
import { AUTO_SCALE_EVENT, Prefs } from '../services/prefs';
import { ChartContent } from './ContentDialogs';
import { DrawingChrome, DrawingUiState, NO_DRAWING_UI } from './DrawingChrome';
import type { CursorMode, MagnetMode } from '../chart/drawings/types';
import { chartSettings, useChartSettings } from '../lib/chartSettings';
import { intervalMs, rangePreset, rangeStart, RangePreset } from '../lib/intervals';
import { compareSymbol, indicatorDef, instanceInputs, liqSettings, liqStyle, unavailableReason, visibleOnInterval } from '../lib/indicators';
import { resolveZone, UTC_ZONE } from '../lib/timezones';
import type { ChartType, IndicatorInstance, PriceScaleMode, RangeRequest } from '../types';
import { ChartLegend } from './ChartLegend';

/** A compared symbol's bars on the chart's interval (Compare / Add symbol). */
interface CompareFeed {
  symbol: string;
  interval: string;
  precision: number;
  hasMore: boolean;
  /** A page of it is on its way. */
  busy: boolean;
  /** It left the chart: what is still on its way is dropped. */
  dead: boolean;
}
import { SeriesMenu } from './SeriesMenu';
import { SymbolInfoModal } from './SymbolInfoModal';
import { NameDialog } from './WatchlistDialogs';
import { Watchlists } from '../services/watchlists';
import { cx, Spinner, toast, useLatest } from './ui';
import { TvIcon } from '../tv/Icon';
import { ChartMenu, LegendMenu, ScaleMenu } from './ChartMenus';

/**
 * One chart pane: a ChartEngine (Lightweight Charts) fed with bars from the
 * market services, plus the things that sit on top of it: legend, canvas
 * overlays, scale and navigation buttons, context menus.
 */

/** Price precision seen for each symbol, reused as the first guess on the next load. */
const precisionCache = new Map<string, number>();

interface OverlayData {
  profile: VolumeProfileResult | null;
  smc: SMCResult | null;
  zones: ZonesAnalysisResult | null;
  cipherA: CipherAResult | null;
  killzones: KillzonesResult | null;
  vwap: AnchoredVwapResult | null;
  htf: HtfLevelsResult | null;
  nakedPoc: NakedPocResult | null;
  session: SessionVolumeResult | null;
}

const EMPTY_OVERLAYS: OverlayData = {
  profile: null, smc: null, zones: null, cipherA: null, killzones: null, vwap: null, htf: null, nakedPoc: null, session: null,
};

export type SettingsTab = 'symbol' | 'status' | 'scales' | 'canvas';

export interface GotoRequest {
  panelId: string;
  time: number;
  nonce: number;
}

interface ChartProps {
  id: string;
  symbol: string;
  interval: string;
  chartType: ChartType;
  scale: PriceScaleMode;
  focused: boolean;
  /** Small pane (grid cell or phone): shorter legend, less right margin. */
  compact: boolean;
  /** The layout shows several charts. */
  multi?: boolean;
  activeDrawingTool: string | null;
  magnet: MagnetMode;
  cursor: CursorMode;
  /** Stay in drawing mode after a drawing is finished. */
  keepDrawing: boolean;
  drawingsLocked: boolean;
  drawingsHidden: boolean;
  onDrawingDone?: () => void;
  /** A tool was chosen with its keyboard shortcut. */
  onPickTool?: (tool: string) => void;
  indicators: IndicatorInstance[];
  onRemoveIndicator: (id: string) => void;
  onToggleIndicator: (id: string) => void;
  onOpenIndicatorSettings: (id: string) => void;
  onMoveIndicator?: (id: string, direction: -1 | 1) => void;
  replayEngine: ReplayEngine;
  isReplayActive: boolean;
  onCrosshairMove?: (time: number | null, price: number | null, sourceId: string) => void;
  externalCrosshair?: { time: number | null; price: number | null } | null;
  /** The view moved: the time (ms) now on the right edge ("Sync in layout: Time"). */
  onViewTime?: (rightEdge: number, sourceId: string) => void;
  /** Put this time on the right edge (sent by the chart of the grid that was scrolled). */
  externalViewTime?: { to: number; nonce: number } | null;
  onPriceUpdate?: (price: number) => void;
  clearDrawingsTrigger?: number;
  rangeRequest?: RangeRequest | null;
  gotoRequest?: GotoRequest | null;
  onOpenSymbolSearch?: () => void;
  /** "Change interval" (a click on the interval in the legend's title). */
  onOpenIntervalDialog?: () => void;
  /** The Indicators dialog ("Add indicator/strategy on X…" of the series menu). */
  onOpenIndicators?: () => void;
  /** The main series is hidden; the series menu's "Hide" / "Show" and the legend's eye toggle it. */
  hidden?: boolean;
  onToggleHidden?: () => void;
  /** A pane separator was dragged: the share of the chart each indicator pane is pinned at now (by instance id). */
  onPaneShares?: (shares: Record<string, number>) => void;
  /** "Visual order" of the main series from the saved chart, and its change from the series menu. */
  mainOrder?: number;
  onMainOrder?: (index: number) => void;
  onCreateAlert?: (price: number | null) => void;
  onRemoveAllIndicators?: () => void;
  onOpenSettings?: (tab?: SettingsTab) => void;
  onSelectScale?: (mode: PriceScaleMode) => void;
  onOpenObjectTree?: () => void;
}

export const Chart: React.FC<ChartProps> = ({
  id,
  symbol,
  interval,
  chartType,
  scale,
  focused,
  compact,
  multi,
  activeDrawingTool,
  magnet,
  cursor,
  keepDrawing,
  drawingsLocked,
  drawingsHidden,
  onDrawingDone,
  onPickTool,
  indicators,
  onRemoveIndicator,
  onToggleIndicator,
  onOpenIndicatorSettings,
  onMoveIndicator,
  replayEngine,
  isReplayActive,
  onCrosshairMove,
  externalCrosshair,
  onViewTime,
  externalViewTime,
  onPriceUpdate,
  clearDrawingsTrigger,
  rangeRequest,
  gotoRequest,
  onOpenSymbolSearch,
  onOpenIntervalDialog,
  onOpenIndicators,
  hidden,
  onToggleHidden,
  onPaneShares,
  mainOrder,
  onMainOrder,
  onCreateAlert,
  onRemoveAllIndicators,
  onOpenSettings,
  onSelectScale,
  onOpenObjectTree,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ChartEngine | null>(null);
  const settings = useChartSettings();
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  /** Loads asked again by the chart itself since the last one that worked (see netRetryDelay). */
  const retryCountRef = useRef(0);
  const [atRealtime, setAtRealtime] = useState(true);
  const [axisWidth, setAxisWidth] = useState(64);
  /** The second price axis, on the other side of the pane: a compared symbol on a "New price scale". */
  const [axis2Width, setAxis2Width] = useState(0);
  /** Why a compared symbol has no line (no data on this timeframe...), by symbol. */
  const [compareErrors, setCompareErrors] = useState<Record<string, string>>({});
  const [autoScale, setAutoScale] = useState(true);
  // The bottom toolbar's auto button (TradingView's) works on the active chart: it asks by event, the chart answers.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('openview:autoscale', { detail: { id, auto: autoScale } }));
  }, [id, autoScale]);
  /** Auto on or off from the button, the scale menu or the bottom bar: the preference of every chart (Prefs.getAutoScale). */
  const toggleAuto = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const next = !engine.isAutoScale();
    historyFor(id, symbol).value(Prefs.getAutoScale(), next, Prefs.getAutoScale, Prefs.setAutoScale);
    Prefs.setAutoScale(next);
  }, [id, symbol]);
  useEffect(() => {
    const onToggle = (e: Event) => {
      if ((e as CustomEvent<{ id: string }>).detail?.id === id) toggleAuto();
    };
    const onPref = (e: Event) => {
      const on = (e as CustomEvent<boolean>).detail;
      engineRef.current?.setAutoScale(on);
      setAutoScale(on);
    };
    window.addEventListener('openview:toggle-autoscale', onToggle);
    window.addEventListener(AUTO_SCALE_EVENT, onPref);
    return () => {
      window.removeEventListener('openview:toggle-autoscale', onToggle);
      window.removeEventListener(AUTO_SCALE_EVENT, onPref);
    };
  }, [id, toggleAuto]);
  const [ov, setOv] = useState<OverlayData>(EMPTY_OVERLAYS);
  const [frvpRange, setFrvpRange] = useState<{ startTimestamp: number; endTimestamp: number } | null>(null);
  const [frvpResult, setFrvpResult] = useState<VolumeProfileResult | null>(null);
  const [frvpPendingStart, setFrvpPendingStart] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; price: number | null; defaultView: boolean; drawings: number } | null>(null);
  const [scaleMenu, setScaleMenu] = useState<{ x: number; y: number; pane?: number } | null>(null);
  /** TradingView's menu of the main series: under the legend's "More" button, or at a right click on the series. */
  const [seriesMenu, setSeriesMenu] = useState<{ x: number; y: number; price: number | null; from: 'legend' | 'chart' } | null>(null);
  /** The main series is the selected source (TradingView frames its title in blue). */
  const [seriesSelected, setSeriesSelected] = useState(false);
  const [symbolInfoOpen, setSymbolInfoOpen] = useState(false);
  /** "Create new list…" of the series menu's watchlist rows. */
  const [createListOpen, setCreateListOpen] = useState(false);
  /** The legend's own menu (a right click on the legend). */
  const [legendMenu, setLegendMenu] = useState<{ x: number; y: number } | null>(null);
  const [drawingUi, setDrawingUi] = useState<DrawingUiState>(NO_DRAWING_UI);
  const controllerRef = useRef<DrawingController | null>(null);
  const scaleButtonRef = useRef<HTMLButtonElement | null>(null);

  const [session] = useState(() => new ChartSession(MarketData));
  const precisionRef = useRef(2);
  const hoverRef = useRef<number | null>(null);
  const legendBus = useRef(new Set<() => void>()).current;
  const overlayBus = useRef(new Set<() => void>()).current;
  const loadingRef = useRef(true);
  const activeCanvasRef = useRef<Set<string>>(new Set());
  const frvpFirstClickRef = useRef<number | null>(null);
  const profileRafRef = useRef(0);
  const prevKeyRef = useRef('');

  const symbolRef = useLatest(symbol);
  const intervalRef = useLatest(interval);
  const chartTypeRef = useLatest(chartType);
  const scaleRef = useLatest(scale);
  const compactRef = useLatest(compact);
  const focusedRef = useLatest(focused);
  const replayActiveRef = useLatest(isReplayActive);
  const replayEngineRef = useLatest(replayEngine);
  const toolRef = useLatest(activeDrawingTool);
  const frvpRangeRef = useLatest(frvpRange);
  const frvpResultRef = useLatest(frvpResult);
  const onCrosshairMoveRef = useLatest(onCrosshairMove);
  const onViewTimeRef = useLatest(onViewTime);
  const onPriceUpdateRef = useLatest(onPriceUpdate);
  const onDrawingDoneRef = useLatest(onDrawingDone);
  const onPickToolRef = useLatest(onPickTool);
  const onSelectScaleRef = useLatest(onSelectScale);
  const onOpenSettingsRef = useLatest(onOpenSettings);
  const onPaneSharesRef = useLatest(onPaneShares);
  const mainOrderRef = useLatest(mainOrder);
  const hiddenRef = useLatest(hidden);
  const onOpenIndicatorSettingsRef = useLatest(onOpenIndicatorSettings);
  const indicatorsRef = useLatest(indicators);

  const overlayChart = useMemo(() => createOverlayChart(() => engineRef.current, overlayBus), [overlayBus]);

  const notifyLegend = useCallback(() => {
    legendBus.forEach((fn) => fn());
  }, [legendBus]);

  /**
   * Maximize a pane or, with Ctrl / ⌘, collapse it (TradingView: only with the cursor tool and nothing selected). The
   * chart lays its panes out on the next frame, so the legends and the covers of the collapsed panes follow it.
   */
  const [, setPaneTick] = useState(0);
  const togglePane = useCallback(
    (paneIndex: number, mod: boolean) => {
      const engine = engineRef.current;
      const controller = controllerRef.current;
      if (!engine || toolRef.current || (controller && controller.selectedIds().length > 0)) return;
      if (!engine.togglePane(paneIndex, mod)) return;
      const refresh = () => {
        setPaneTick((t) => (t + 1) % 1_000_000);
        notifyLegend();
      };
      refresh();
      requestAnimationFrame(() => requestAnimationFrame(refresh));
      window.setTimeout(refresh, 150);
    },
    [notifyLegend, toolRef]
  );
  const togglePaneRef = useLatest(togglePane);

  // --- canvas overlays ------------------------------------------------------

  const recalcProfile = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const all = engine.getBars();
    if (all.length === 0) return;
    const range = engine.visibleIndexRange();
    const slice = range && range.to - range.from > 5 ? all.slice(range.from, range.to + 1) : all.slice(-150);
    try {
      const profile = VolumeProfileCalculator.calculate(slice) ?? null;
      setOv((prev) => ({ ...prev, profile }));
    } catch (err) {
      console.warn('Volume profile failed', err);
    }
  }, []);

  /** Recalculate the canvas overlays that are switched on. */
  const recalcOverlays = useCallback(
    (bars: KLineBar[]) => {
      const types = activeCanvasRef.current;
      const run = <T,>(enabled: boolean, minBars: number, fn: () => T | null): T | null => {
        if (!enabled || bars.length <= minBars) return null;
        try {
          return fn();
        } catch (err) {
          console.warn('Overlay calculation failed', err);
          return null;
        }
      };
      const zonesOn = types.has('SUPPLY_DEMAND') || types.has('LIQUIDITY_SWEEP') || types.has('PREMIUM_DISCOUNT');
      const next: Partial<OverlayData> = {
        smc: run(types.has('SMC'), 5, () => SMCCalculator.calculate(bars.slice(-200))),
        zones: run(zonesOn, 10, () => SupplyDemandCalculator.calculate(bars.slice(-250))),
        cipherA: run(types.has('CIPHER_A'), 30, () => CipherACalculator.calculate(bars.slice(-250))),
        killzones: run(types.has('KILLZONES'), 20, () => KillzonesCalculator.calculate(bars.slice(-300))),
        vwap: run(types.has('AVWAP'), 10, () => AnchoredVwapCalculator.calculate(bars.slice(-250), 'HIGH')),
        htf: run(types.has('HTF_LEVELS'), 10, () => HtfLevelsCalculator.calculate(bars)),
        nakedPoc: run(types.has('NAKED_POC'), 30, () => NakedPocCalculator.calculate(bars)),
        session: run(types.has('DAILY_SVP'), 20, () => SessionVolumeCalculator.calculate(bars, 6)),
      };
      setOv((prev) => ({ ...prev, ...next, profile: types.has('VP') ? prev.profile : null }));
      if (types.has('VP')) recalcProfile();
      const range = frvpRangeRef.current;
      if (range) {
        const slice = bars.filter((b) => b.timestamp >= range.startTimestamp && b.timestamp <= range.endTimestamp);
        if (slice.length > 0) setFrvpResult(VolumeProfileCalculator.calculate(slice, 35) ?? null);
      }
    },
    [recalcProfile, frvpRangeRef]
  );

  // --- drawings -------------------------------------------------------------

  const clearDrawings = useCallback(() => {
    controllerRef.current?.removeAll(!drawingPrefs.get().removeLocked);
    setFrvpRange(null);
    setFrvpResult(null);
  }, []);

  // --- view -----------------------------------------------------------------

  const resetView = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.resetView(compactRef.current);
    if (Prefs.getAutoScale()) {
      setAutoScale(true);
      return;
    }
    // Auto is off by preference: the scale fits the bars once (the library fits on its next paint), then stays manual.
    const fitted = engine;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (engineRef.current !== fitted || Prefs.getAutoScale()) return;
      fitted.setAutoScale(false);
      setAutoScale(false);
    }));
  }, [compactRef]);

  /**
   * "Add text note for X" (the series menu, Alt + N). TradingView writes the note into its notes panel; OpenView has
   * none, so the note is its Note drawing on the last bar at the price, with the text editor open.
   */
  const addTextNote = (price: number | null) => {
    const engine = engineRef.current;
    const controller = controllerRef.current;
    const bars = engine?.getViewBars() ?? [];
    if (!engine || !controller || bars.length === 0) return;
    const last = bars[bars.length - 1];
    const noteId = controller.addAt('note', last.timestamp, price ?? last.close);
    if (noteId) setDrawingUi((u) => ({ ...u, edit: noteId, menu: null }));
  };

  /**
   * Keys of this chart, called by the app's dispatcher for the focused chart. The order is TradingView's: its chart
   * keyboard module (move the selected drawings, scroll, zoom) acts before the hotkey groups (chunk 81242, class with
   * _handleMoveDrawingsKeyDown / _handleScrollKeyDown / _handleZoomKeyDown; hotkeys in module 571566).
   */
  const heldKeyRef = useRef(0);
  const handleKey = (e: KeyboardEvent): boolean => {
    const engine = engineRef.current;
    if (!engine) return false;
    if (controllerRef.current?.handleKey(e)) return true;
    const key = keyCodeOf(e);
    const hash = hashOf(e);
    const mods = hash - key;
    if (hash === ALT + 78) {
      addTextNote(null);
      return true;
    }
    if (key === KEY.left || key === KEY.right) {
      // While an arrow is down the move runs by itself; repeats and other arrows are not read.
      if (heldKeyRef.current) return heldKeyRef.current === key;
      const dir = key === KEY.left ? 1 : -1;
      // ⌘ + arrow is the browser's back / forward on a Mac, so only Option glides there.
      const glide = mods === ALT || (mods === MOD && !(isMacKeyboard && e.metaKey));
      if (mods === 0) engine.moveByBar(dir);
      else if (glide) engine.move(dir);
      else if (mods === ALT + SHIFT) {
        if (dir === -1) engine.scrollToRealtime();
        else engine.scrollToFirstBar();
      } else return false;
      heldKeyRef.current = key;
      return true;
    }
    if (mods === MOD && (key === KEY.up || key === KEY.down)) {
      engine.zoomStep(key === KEY.up);
      return true;
    }
    if (e.repeat) return false;
    if (hash === ALT + A('r')) resetView();
    else if (hash === MOD + ALT + A('q')) engine.resetTimeScale();
    else if (hash === ALT + A('l')) onSelectScaleRef.current?.(scaleRef.current === 'log' ? 'normal' : 'log');
    else if (hash === ALT + A('p')) onSelectScaleRef.current?.(scaleRef.current === 'percent' ? 'normal' : 'percent');
    else if (hash === ALT + A('i'))
      chartSettings.update((s) => {
        s.scales.invert = !s.scales.invert;
      });
    else return false;
    return true;
  };
  const handleKeyRef = useLatest(handleKey);

  // Compare / Add symbol: the other symbols' bars on this chart's interval, by symbol.
  const compareFeeds = useRef(new Map<string, CompareFeed>());
  /** A compared symbol's history reaches as far back as the chart's own: older pages, a few at most per call. */
  const coverCompare = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    for (const feed of compareFeeds.current.values()) {
      if (feed.busy || feed.dead) continue;
      feed.busy = true;
      void (async () => {
        try {
          for (let page = 0; page < 8; page++) {
            const first = session.bars[0];
            const compared = engine.externalBars(feed.symbol);
            if (feed.dead || !first || !feed.hasMore || compared.length === 0 || compared[0].timestamp <= first.timestamp) break;
            const firstTs = compared[0].timestamp;
            const older = await MarketData.fetchBars(feed.symbol, feed.interval, { limit: 1000, endTime: firstTs - 1 });
            if (feed.dead) return;
            const add = older.bars.filter((b) => b.timestamp < firstTs);
            feed.hasMore = older.hasMore && add.length > 0;
            if (add.length === 0) break;
            engine.setExternalBars(feed.symbol, add.concat(engine.externalBars(feed.symbol)), feed.precision);
          }
        } catch (err) {
          console.warn('Older bars of a compared symbol could not be loaded', err);
          feed.hasMore = false;
        } finally {
          feed.busy = false;
        }
      })();
    }
  }, [session]);

  const recalcOverlaysRef = useLatest(recalcOverlays);

  // 1. Create the chart once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const engine = new ChartEngine(
      el,
      { settings: chartSettings.get(), chartType: chartTypeRef.current, scale: scaleRef.current, interval: intervalRef.current },
      {
        onHover: (index) => {
          hoverRef.current = index;
          notifyLegend();
        },
        onPaint: () => {
          overlayBus.forEach((fn) => fn());
          const width = engine.axisWidth();
          if (width > 0) setAxisWidth((w) => (w === width ? w : width));
          const width2 = engine.secondAxisWidth();
          setAxis2Width((w) => (w === width2 ? w : width2));
          const auto = engine.isAutoScale();
          setAutoScale((a) => (a === auto ? a : auto));
          notifyLegend();
        },
        onRange: ({ atRealtime: live, nearStart }) => {
          setAtRealtime((prev) => (prev === live ? prev : live));
          if (nearStart) void session.older();
          if (activeCanvasRef.current.has('VP') && !profileRafRef.current) {
            profileRafRef.current = requestAnimationFrame(() => {
              profileRafRef.current = 0;
              recalcProfile();
            });
          }
        },
        onCrosshair: (time, price) => onCrosshairMoveRef.current?.(time, price, id),
        onViewTime: (to) => onViewTimeRef.current?.(to, id),
        onPaneShares: (shares) => onPaneSharesRef.current?.(shares),
      }
    );
    engine.setMainOrder(mainOrderRef.current);
    engine.setMainVisible(!hiddenRef.current);
    engineRef.current = engine;

    const controller = new DrawingController({
      chartId: id,
      symbol: () => symbolRef.current,
      engine,
      el,
      interval: () => intervalRef.current,
      focused: () => focusedRef.current,
      onToolDone: () => onDrawingDoneRef.current?.(),
      onPickTool: (tool) => onPickToolRef.current?.(tool),
      onOpenSettings: (drawingId) => setDrawingUi((u) => ({ ...u, settings: drawingId, menu: null })),
      onEditText: (drawingId) => setDrawingUi((u) => ({ ...u, edit: drawingId, menu: null })),
      onContextMenu: (drawingId, x, y) => setDrawingUi((u) => ({ ...u, menu: { id: drawingId, x, y } })),
    });
    controllerRef.current = controller;
    drawingHub.register(id, controller);

    const paneZero = (param: MouseEventParams<Time>) => param.point && (param.paneIndex === undefined || param.paneIndex === 0);

    const onClick = (param: MouseEventParams<Time>) => {
      if (!param.point || !paneZero(param)) return;
      const bars = engine.getBars();
      const tool = toolRef.current;
      const at = engine.pointAt(param.point.x, param.point.y);
      if (!at || bars.length === 0) return;
      const bar = bars[Math.max(0, Math.min(bars.length - 1, Math.round(at.index)))];

      // Fixed range volume profile: first click sets the start bar, the second the end bar.
      if (tool === 'frvp') {
        if (frvpFirstClickRef.current === null) {
          frvpFirstClickRef.current = bar.timestamp;
          setFrvpPendingStart(bar.timestamp);
          return;
        }
        const start = Math.min(frvpFirstClickRef.current, bar.timestamp);
        const end = Math.max(frvpFirstClickRef.current, bar.timestamp);
        frvpFirstClickRef.current = null;
        setFrvpPendingStart(null);
        setFrvpRange({ startTimestamp: start, endTimestamp: end });
        const rangeBars = bars.filter((b) => b.timestamp >= start && b.timestamp <= end);
        if (rangeBars.length > 0) setFrvpResult(VolumeProfileCalculator.calculate(rangeBars, 35) ?? null);
        onDrawingDoneRef.current?.();
        return;
      }

      // A click that placed, selected or moved a drawing is not a click on the chart.
      if (controller.recentlyHandled()) return;
      if (replayActiveRef.current) replayEngineRef.current.startReplay(bar.timestamp);
    };

    // Double click, as on TradingView (_mouseDoubleClickOrDoubleTapEvent): on the candles or on an indicator's line it
    // opens the settings; on the empty part of a pane it maximizes the pane, with Ctrl / ⌘ it collapses it.
    const onDblClick = (param: MouseEventParams<Time>) => {
      if (!param.point || toolRef.current || controller.recentlyHandled()) return;
      const paneIndex = param.paneIndex ?? 0;
      const source = param.sourceEvent;
      const togglePane = () => togglePaneRef.current(paneIndex, !!source && (source.ctrlKey || source.metaKey));
      // What a collapsed pane holds is not drawn and takes no clicks (TradingView's dataSourceAtPoint returns null there).
      if (engine.paneCollapsed(paneIndex)) {
        togglePane();
        return;
      }
      if (paneIndex !== 0) {
        const inst = indicatorsRef.current.find((i) => engine.paneBox(i.id)?.index === paneIndex);
        if (inst && param.hoveredSeries) onOpenIndicatorSettingsRef.current(inst.id);
        else togglePane();
        return;
      }
      const at = engine.pointAt(param.point.x, param.point.y);
      const bar = at ? engine.getViewBars()[Math.round(at.index)] : undefined;
      const top = bar ? engine.yOfPrice(bar.high) : null;
      const bottom = bar ? engine.yOfPrice(bar.low) : null;
      if (top !== null && bottom !== null && param.point.y >= top - 4 && param.point.y <= bottom + 4) onOpenSettingsRef.current?.('symbol');
      else togglePane();
    };

    engine.chart.subscribeClick(onClick);
    engine.chart.subscribeDblClick(onDblClick);
    setReady(true);

    return () => {
      session.close();
      if (profileRafRef.current) cancelAnimationFrame(profileRafRef.current);
      profileRafRef.current = 0;
      drawingHub.unregister(id, controller);
      controller.destroy();
      controllerRef.current = null;
      engineRef.current = null;
      engine.destroy();
      setReady(false);
    };
    // The engine lives as long as the component; everything else reaches it through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2. Load data when the symbol, interval or mode changes
  const rangeNonce = rangeRequest && (rangeRequest.panelId === id || rangeRequest.panelId === '*') ? rangeRequest.nonce : 0;
  // A TradingView symbol is loaded again when its session changes (regular or extended hours), which it also does
  // when the symbol's facts arrive and say that it has the extended session the user asked for.
  useStore(tvSessionStore);
  useStore(tvSymbolsVersion);
  const sessionKey = sourceOf(symbol) === 'tv' ? tvSessionOf(symbol, interval) : '';
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !ready) return;
    let disposed = false;
    loadingRef.current = true;
    setLoading(true);
    setError(null);
    hoverRef.current = null;
    const pending = rangeNonce && rangeRequest ? rangeRequest : null;

    const key = JSON.stringify([symbol, interval, sessionKey]);
    const changed = prevKeyRef.current !== key;
    if (changed) retryCountRef.current = 0;
    let retryTimer = 0;
    // "Save chart left edge position when changing interval": the time on the left edge, read while the old bars are still there.
    let keepLeft: number | null = null;
    if (changed) {
      const symbolChanged = (prevKeyRef.current && JSON.parse(prevKeyRef.current)[0]) !== symbol;
      if (!symbolChanged && chartSettings.get().scales.saveLeftEdge) keepLeft = engine.viewState().leftTime;
      prevKeyRef.current = key;
      engine.setBars([]);
      frvpFirstClickRef.current = null;
      setFrvpRange(null);
      setFrvpResult(null);
      setFrvpPendingStart(null);
      setOv(EMPTY_OVERLAYS);
      if (symbolChanged) {
        // The drawings of the new symbol appear with its bars.
        controllerRef.current?.setSymbol('');
        setDrawingUi(NO_DRAWING_UI);
      }
    }

    const guess = precisionCache.get(symbol) ?? quoteHub.get(symbol)?.precision ?? 2;
    precisionRef.current = guess;
    const info = describeSymbol(symbol);
    engine.setSymbolInfo(info.ticker, info.description);
    engine.setInterval(interval);
    engine.setPrecision(guess);
    notifyLegend();

    const finish = (message: string | null) => {
      loadingRef.current = false;
      setLoading(false);
      setError(message);
      notifyLegend();
    };

    const applyRange = (preset: RangePreset) => {
      const utc = resolveZone(chartSettings.get().symbol.timezone) === UTC_ZONE;
      engine.showFrom(rangeStart(preset, Date.now(), utc));
    };

    const preset = pending ? rangePreset(pending.preset) : undefined;
    let limit = 1000;
    if (preset) {
      const start = rangeStart(preset, Date.now(), true);
      if (start !== null) limit = Math.ceil((Date.now() - start) / intervalMs(interval)) + 30;
      limit = Math.max(300, Math.min(5000, limit));
    }

    const source = sourceOf(symbol);
    // Mark, pool, synthetic and extended-session prices are not the watchlist's regular last trade.
    const feedsQuote = !['hyperliquid', 'dex', 'spread'].includes(source) && !(source === 'tv' && sessionKey === 'extended');
    let lastRecalc = 0;
    void session.open({
      id, symbol, interval, sessionKey, limit, replay: replayEngine, playing: isReplayActive,
      focused: () => focusedRef.current,
      history(bars, reason, decimals) {
        if (reason !== 'initial') {
          engine.setBars(bars, reason !== 'start');
          if (reason === 'older') coverCompare();
          if (reason === 'start') engine.scrollToRealtime();
          recalcOverlaysRef.current(bars);
          finish(null);
          return;
        }
        if (bars.length === 0) {
          engine.setBars([]);
          finish(`No data for ${describeSymbol(symbol).ticker} on this timeframe.`);
          return;
        }
        const precision = Math.min(10, Math.max(0, decimals ?? guess));
        precisionRef.current = precision;
        precisionCache.set(symbol, precision);
        engine.setPrecision(precision);
        engine.setValueFormat((peekTvSymbol(symbol) as { format?: string } | null)?.format);
        engine.setBars(bars);
        coverCompare();
        const lastBar = bars[bars.length - 1];
        onPriceUpdateRef.current?.(lastBar.close);
        controllerRef.current?.setSymbol(symbol);
        if (preset) applyRange(preset);
        else if (changed && keepLeft !== null && keepLeft >= bars[0].timestamp) engine.alignLeftEdge(keepLeft);
        else if (changed) resetView();
        recalcOverlays(bars);
        finish(null);
        retryCountRef.current = 0;
      },
      tick(bar, bars) {
        engine.updateLast(bar);
        onPriceUpdateRef.current?.(bar.close);
        if (!isReplayActive && feedsQuote) quoteHub.feedPrice(symbol, bar.close);
        notifyLegend();
        const now = Date.now();
        if (isReplayActive || now - lastRecalc > 2000) {
          lastRecalc = now;
          if (isReplayActive || activeCanvasRef.current.size || frvpRangeRef.current) recalcOverlaysRef.current(bars);
        }
      },
      error(err, paging) {
        if (paging) {
          console.warn('Older bars could not be loaded', err);
          toast('Older bars could not be loaded.', 'error');
          return;
        }
        console.error('Chart data could not be loaded', err);
        engine.setBars([]);
        finish(err instanceof Error ? err.message : 'Chart data could not be loaded.');
        // A closed or unreachable host: the load is asked again by itself, once, when the pause is over (or after a
        // few seconds), and only in a tab that is shown. Nothing else is retried.
        const delay = netRetryDelay(err, retryCountRef.current);
        if (delay === null) return;
        retryCountRef.current++;
        const again = () => {
          if (disposed) return;
          if (document.hidden) retryTimer = window.setTimeout(again, 3000);
          else setReloadNonce((n) => n + 1);
        };
        retryTimer = window.setTimeout(again, delay);
      },
    });

    // The spinner never stays up forever on a hung request.
    const safety = window.setTimeout(() => {
      if (!disposed && loadingRef.current) {
        loadingRef.current = false;
        setLoading(false);
      }
    }, 20000);
    return () => {
      disposed = true;
      session.close();
      window.clearTimeout(safety);
      window.clearTimeout(retryTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, symbol, interval, isReplayActive, reloadNonce, rangeNonce, ready, sessionKey]);

  // 3a. Compare / Add symbol: each compared symbol's bars on this chart's interval, through the same throttled page
  // loader and the same live streams as the charts' own bars and the spread legs', so a symbol that is on a chart
  // already costs no request more. A symbol's feed lives until it leaves the chart or the interval changes.
  const compareKey = useMemo(() => [...new Set(indicators.map(compareSymbol).filter((s): s is string => !!s))].sort().join('\n'), [indicators]);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !ready) return;
    const feeds = compareFeeds.current;
    const wanted = new Set(compareKey ? compareKey.split('\n') : []);
    const fail = (sym: string, message: string | null) =>
      setCompareErrors((prev) => {
        if ((prev[sym] ?? null) === message) return prev;
        const next = { ...prev };
        if (message === null) delete next[sym];
        else next[sym] = message;
        return next;
      });
    for (const feed of [...feeds.values()]) {
      if (wanted.has(feed.symbol) && feed.interval === interval) continue;
      feed.dead = true;
      feeds.delete(feed.symbol);
      MarketData.unsubscribeBars(`${id}:compare:${feed.symbol}`);
      engine.setExternalBars(feed.symbol, null);
      fail(feed.symbol, null);
    }
    for (const sym of wanted) {
      if (feeds.has(sym)) continue;
      const feed: CompareFeed = { symbol: sym, interval, precision: 2, hasMore: false, busy: true, dead: false };
      feeds.set(sym, feed);
      MarketData.fetchBars(sym, interval, { limit: 1000 })
        .then((page) => {
          if (feed.dead) return;
          feed.precision = Math.min(10, Math.max(0, page.precision));
          feed.hasMore = page.hasMore;
          feed.busy = false;
          engine.setExternalBars(sym, page.bars, feed.precision);
          const last = page.bars[page.bars.length - 1];
          fail(sym, last ? null : 'No data on this timeframe');
          notifyLegend();
          if (!last) return;
          MarketData.subscribeBars(
            `${id}:compare:${sym}`,
            sym,
            interval,
            (bar) => {
              if (feed.dead) return;
              engine.updateExternalLast(sym, bar);
              notifyLegend();
            },
            last
          );
          coverCompare();
        })
        .catch((err) => {
          if (feed.dead) return;
          feed.busy = false;
          console.warn(`${sym} could not be loaded for the comparison`, err);
          fail(sym, err instanceof Error && err.message ? err.message : 'No data');
          notifyLegend();
        });
    }
  }, [compareKey, interval, id, ready, notifyLegend, coverCompare]);
  useEffect(
    () => () => {
      for (const feed of compareFeeds.current.values()) {
        feed.dead = true;
        MarketData.unsubscribeBars(`${id}:compare:${feed.symbol}`);
      }
      compareFeeds.current.clear();
    },
    [id]
  );

  // 3b. US recessions: the NBER's periods from the box service (FRED USRECD, asked there once a day at most).
  const wantsRecessions = indicators.some((i) => i.type === 'RECESSIONS');
  useEffect(() => {
    if (!wantsRecessions || !ready) return;
    let stale = false;
    loadRecessions()
      .then((r) => {
        if (stale) return;
        engineRef.current?.setRecessions(r.periods);
        notifyLegend();
      })
      .catch((err) => {
        if (stale) return;
        console.warn('The US recession dates could not be loaded', err);
        toast('The US recession dates could not be loaded.', 'error');
      });
    return () => {
      stale = true;
    };
  }, [wantsRecessions, ready, notifyLegend]);

  // 3. Indicators
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !ready) return;
    const source = sourceOf(symbol);
    engine.setIndicators(indicators, source);
    const canvasTypes = new Set<string>();
    for (const inst of indicators) {
      const def = indicatorDef(inst.type);
      // The liquidation heatmap is the engine's own (effect 3c): none of the overlay calculations is its.
      if (def && def.engine === 'canvas' && def.type !== 'LIQUIDATION_HEATMAP' && inst.visible && !unavailableReason(def, source)) canvasTypes.add(inst.type);
    }
    activeCanvasRef.current = canvasTypes;
    if (engine.getBars().length > 0) recalcOverlays(engine.getBars());
    notifyLegend();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indicators, symbol, interval, ready]);

  // 4. Chart type, price scale, settings, countdown
  // One of TradingView's series that is a single value per bar (economic data: `visible_plots_set` "c") has no
  // candles to draw: bar styles become TradingView's step line for it.
  const tvFacts = useStore(tvSymbolsVersion);
  useEffect(() => {
    const closeOnly = peekTvSymbol(symbol)?.plots === 'c';
    const ohlcStyle = chartType === 'candles' || chartType === 'bars' || chartType === 'hollow' || chartType === 'highLow' || chartType === 'heikin' || chartType === 'columns';
    engineRef.current?.setChartType(closeOnly && ohlcStyle ? 'stepLine' : chartType);
    notifyLegend();
  }, [chartType, ready, notifyLegend, symbol, tvFacts]);

  useEffect(() => {
    engineRef.current?.setScaleMode(scale);
  }, [scale, ready]);

  useEffect(() => {
    engineRef.current?.setMainOrder(mainOrder);
  }, [mainOrder, ready]);

  useEffect(() => {
    engineRef.current?.setMainVisible(!hidden);
    notifyLegend();
  }, [hidden, ready, notifyLegend]);

  // The selection of the main series goes with a click anywhere else and with Escape, as any selection on TradingView.
  useEffect(() => {
    if (!seriesSelected) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Element | null;
      if (target && target.closest('[data-testid="legend-item"], .tv-menu, [role="dialog"], .tv-flagpop')) return;
      setSeriesSelected(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSeriesSelected(false);
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('touchstart', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('touchstart', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [seriesSelected]);
  useEffect(() => setSeriesSelected(false), [symbol]);

  useEffect(() => {
    engineRef.current?.setSettings(settings);
    notifyLegend();
  }, [settings, ready, notifyLegend]);

  useEffect(() => {
    engineRef.current?.setReplayMode(isReplayActive);
  }, [isReplayActive, ready]);

  const gotoNonce = gotoRequest && gotoRequest.panelId === id ? gotoRequest.nonce : 0;
  useEffect(() => {
    if (gotoNonce && gotoRequest) engineRef.current?.goTo(gotoRequest.time);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gotoNonce]);

  // 5. Crosshair from another chart of the grid
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || externalCrosshair === undefined) return;
    engine.setExternalCrosshair(externalCrosshair?.time ?? null, externalCrosshair?.price ?? null);
  }, [externalCrosshair]);

  // 5b. Scroll position from another chart of the grid
  const viewNonce = externalViewTime?.nonce ?? 0;
  useEffect(() => {
    if (externalViewTime && !loadingRef.current) engineRef.current?.setRightEdgeTime(externalViewTime.to);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewNonce]);

  // 6. Drawing tools
  useEffect(() => {
    if (activeDrawingTool !== 'frvp') {
      frvpFirstClickRef.current = null;
      setFrvpPendingStart(null);
    }
    controllerRef.current?.setTool(activeDrawingTool);
  }, [activeDrawingTool, ready]);

  useEffect(() => {
    controllerRef.current?.setOptions({ magnet, keep: keepDrawing, lockAll: drawingsLocked, hideAll: drawingsHidden, cursor });
  }, [magnet, keepDrawing, drawingsLocked, drawingsHidden, cursor, ready]);

  useEffect(() => {
    if (clearDrawingsTrigger) clearDrawings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearDrawingsTrigger]);

  // 7. Registry entry (snapshots, UI check)
  useEffect(() => {
    // The box records the open interest of the Hyperliquid perps this browser shows.
    OpenInterest.syncWatch();
    chartRegistry.register(id, {
      id,
      symbol,
      interval,
      getContainer: () => containerRef.current,
      getBars: () => session.bars,
      getLiveUpdateCount: () => session.liveCount,
      compareBars: (other: string) => engineRef.current?.externalBars(other) ?? [],
      plotValues: (inst: string, plot: string) => engineRef.current?.plotValues(inst, plot) ?? [],
      indicatorScale: (inst: string) => engineRef.current?.runtimeScale(inst) ?? null,
      bandRuns: (inst: string) => engineRef.current?.bandRuns(inst) ?? [],
      liqAt: (index: number, price: number) => engineRef.current?.heatAt(index, price) ?? null,
      liqColumn: (index: number) => engineRef.current?.heatColumn(index) ?? null,
      pixelOf: (index: number, price: number) => {
        const engine = engineRef.current;
        const el = containerRef.current;
        const x = engine?.xOfIndex(index) ?? null;
        const y = engine?.yOfPrice(price) ?? null;
        if (!engine || !el || x === null || y === null) return null;
        const box = el.getBoundingClientRect();
        return { x: box.left + engine.paneLeft() + x, y: box.top + y };
      },
      secondAxisWidth: () => engineRef.current?.secondAxisWidth() ?? 0,
      hitSeries: (clientX: number, clientY: number) => hitSeriesRef.current(clientX, clientY),
      getSnapshotBase64: () => engineRef.current?.screenshot() ?? null,
      autoFrameForAI: () => engineRef.current?.resetView(false),
      zoom: (factor: number) => engineRef.current?.zoom(factor),
      handleKey: (e: KeyboardEvent) => handleKeyRef.current(e),
      createPositionOverlay: () => null,
      getState: () => {
        const engine = engineRef.current;
        return {
          scale: scaleRef.current,
          chartType: chartTypeRef.current,
          drawings: controllerRef.current?.count() ?? 0,
          drawing: controllerRef.current?.state() ?? null,
          frvp: frvpRangeRef.current ? { start: frvpRangeRef.current.startTimestamp, end: frvpRangeRef.current.endTimestamp, rows: frvpResultRef.current?.rows.length ?? 0 } : null,
          panes: engine ? engine.chart.panes().length : 0,
          paneLayout: engine?.paneState() ?? null,
          // The main series: drawn or hidden, and its place among the series of its pane ("Visual order").
          main: engine ? { visible: engine.mainVisible(), order: engine.mainOrder() } : null,
          scroll: engine ? engine.chart.timeScale().scrollPosition() : 0,
          visible: engine?.visibleIndexRange() ?? null,
          axisWidth: engine?.axisWidth() ?? 0,
          autoScale: engine?.isAutoScale() ?? true,
          defaultView: engine?.isDefaultView() ?? true,
          inverted: chartSettings.get().scales.invert,
          axisSide: chartSettings.get().scales.placement === 'left' ? 'left' : 'right',
          canvas: engine?.canvasState() ?? null,
          view: engine?.viewState() ?? null,
          timeRange: engine?.visibleTimeRange() ?? null,
          externalCrosshair: engine?.externalCrosshairTime() ?? null,
          liqmap: engine?.heatmapState() ?? null,
          crosshair: engine?.crosshairState() ?? null,
          timezone: chartSettings.get().symbol.timezone,
        };
      },
    });
    return () => {
      chartRegistry.unregister(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the four refs it reads (frvpRange, frvpResult, handleKey, hitSeries) never change, and hitSeriesRef is declared further down: the list is read before it exists
  }, [id, symbol, interval, chartTypeRef, scaleRef]);

  // 8. Quote for the legend and for the next load's precision
  useEffect(() => {
    quoteHub.watch(`chart:${id}`, [symbol]);
    return () => quoteHub.watch(`chart:${id}`, []);
  }, [id, symbol]);

  // 8b. The pre-market, post-market or overnight price of a stock while that session runs: TradingView's label on
  // the price scale with its dotted line. The quote hub holds the price (it changes with every trade, so the chart
  // listens to the hub instead of rendering); the engine draws it where TradingView's source would.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !ready) return;
    if (sourceOf(symbol) !== 'tv') {
      engine.setPrePost(null);
      return;
    }
    const apply = () => {
      const ext = quoteHub.get(symbol)?.ext ?? null;
      const shown = ext !== null && ext.price !== null && extraHoursVisibleOn(ext.session, { info: peekTvSymbol(symbol), interval, sessionId: tvSessionOf(symbol, interval) });
      engine.setPrePost(shown && ext && ext.price !== null ? { session: ext.session, price: ext.price } : null);
    };
    apply();
    return quoteHub.subscribe(apply);
  }, [symbol, interval, ready, sessionKey, tvFacts]);

  // 8c. An extended-hours chart shades its pre-market and post-market bars (TradingView's session backgrounds).
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !ready) return;
    const info = sourceOf(symbol) === 'tv' ? peekTvSymbol(symbol) : null;
    if (!info || !prePostBackgroundsOn({ info, interval, sessionId: sessionKey })) {
      engine.setSessionKinds(null);
      return;
    }
    const hours = prePostHours(info);
    const timezone = info.timezone || 'Etc/UTC';
    engine.setSessionKinds((t) => sessionKindAt(t, hours, timezone));
  }, [symbol, interval, ready, sessionKey, tvFacts]);

  // 9. The focused chart owns the replay data
  useEffect(() => {
    if (focused && !isReplayActive) replayEngine.setBars(session.bars);
  }, [focused, isReplayActive, replayEngine, session]);

  // 11. The arrow key that scrolls the chart is released: the bar steps or the glide end (TradingView's _handleScrollKeyUp).
  useEffect(() => {
    const stop = () => {
      if (!heldKeyRef.current) return;
      heldKeyRef.current = 0;
      engineRef.current?.stopMove();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (keyCodeOf(e) === heldKeyRef.current) stop();
    };
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', stop);
    };
  }, []);

  /** Whether the main series is under a viewport point (the price axis and a collapsed main pane excluded). */
  const hitSeriesAt = (clientX: number, clientY: number): boolean => {
    const engine = engineRef.current;
    const el = containerRef.current;
    if (!engine || !el || engine.paneCollapsed(0)) return false;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const pane = engine.mainPaneSize();
    const paneX = x - engine.paneLeft();
    return y >= 0 && y <= pane.height && paneX >= 0 && paneX <= pane.width && engine.hitMain(paneX, y);
  };
  const hitSeriesRef = useLatest(hitSeriesAt);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const engine = engineRef.current;
    const el = containerRef.current;
    if (!engine || !el) return;
    // The legend has a menu of its own (TradingView's onShowLegendWidgetContextMenu): what the status line shows.
    if ((e.target as Element).closest?.('[data-testid="legend"], [data-legend="pane"]')) {
      setLegendMenu({ x: e.clientX, y: e.clientY });
      return;
    }
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const pane = engine.mainPaneSize();
    const onRight = settings.scales.placement !== 'left';
    const overAxis = onRight ? x >= rect.width - axisWidth : x <= axisWidth;
    if (overAxis) {
      // An indicator pane's scale has a mode of its own (TradingView's per-pane price scale).
      setScaleMenu({ x: e.clientX, y: e.clientY, pane: engine.paneAtY(y) });
      return;
    }
    const controller = controllerRef.current;
    const hit = controller?.hitClient(e.clientX, e.clientY) ?? null;
    if (controller && hit) {
      controller.select(hit);
      setDrawingUi((u) => ({ ...u, menu: { id: hit, x: e.clientX, y: e.clientY } }));
      return;
    }
    let price: number | null = null;
    const paneX = x - engine.paneLeft();
    if (y <= pane.height && paneX >= 0 && paneX <= pane.width) {
      const at = engine.pointAt(paneX, y);
      if (at && Number.isFinite(at.price) && at.price > 0) price = Number(at.price.toFixed(engine.pricePrecision));
    }
    // A right click on the series itself selects it and opens its own menu with the price under the pointer
    // (TradingView's showContextMenuForSources); anywhere else it is the chart's menu.
    if (hitSeriesAt(e.clientX, e.clientY)) {
      setSeriesSelected(true);
      setSeriesMenu({ x: e.clientX, y: e.clientY, price, from: 'chart' });
      return;
    }
    setMenu({ x: e.clientX, y: e.clientY, price, defaultView: engine.isDefaultView(), drawings: controller?.count() ?? 0 });
  };

  const source = sourceOf(symbol);
  // A name that arrives after the bars (a pool named by DexScreener, the stock listing) reaches the chart's title too.
  const metaVersion = useSymbolMetaVersion();
  useEffect(() => {
    if (!metaVersion || !engineRef.current) return;
    const info = describeSymbol(symbol);
    engineRef.current.setSymbolInfo(info.ticker, info.description);
  }, [metaVersion, symbol]);
  // 3c. Liquidation heatmap: the open interest of the symbol's perpetual, loaded once and kept
  // (services/openInterest.ts), and the field the model builds from it over this chart's bars (shared/liqmap.ts).
  const liqInst = indicators.find((i) => i.type === 'LIQUIDATION_HEATMAP');
  const liqKey = liqInst ? JSON.stringify([liqInst.visible && visibleOnInterval(liqInst, interval), liqInst.inputs ?? null, liqInst.opacity ?? 1]) : '';
  const liqInstRef = useLatest(liqInst);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !ready) return;
    const say = (info: HeatmapInfo | null) => {
      engine.setHeatmapInfo(info);
      notifyLegend();
    };
    const nothing = (info: HeatmapInfo | null) => {
      engine.setHeatBuilder(null);
      engine.setHeatmap(null, { visible: false, opacity: 1, levels: 0 });
      say(info);
    };
    const inst = liqInstRef.current;
    const def = indicatorDef('LIQUIDATION_HEATMAP');
    if (!inst || !def) return nothing(null);
    const inputs = instanceInputs(def, inst);
    const source = oiSourceFor(symbol, inputs.oiPerp !== false);
    if (!source) return nothing({ status: 'none', label: '', note: 'No open interest for this symbol' });
    const iv = intervalMs(interval);
    const period = oiPeriodFor(iv);
    if (period === null) return nothing({ status: 'none', label: source.label, note: 'Not available under 5 minutes' });
    // Hidden: nothing is loaded for it. Nor in a replay, whose bars end before the open interest does.
    if (!inst.visible || !visibleOnInterval(inst, interval) || isReplayActive) return nothing(null);
    const settings = liqSettings(inputs);
    const levels = Math.round(Number(inputs.levels) || 0);
    const style = liqStyle(inputs);
    const opacity = inst.opacity ?? 1;
    let series: OiSeries | null = OpenInterest.peek(source, period);
    let dead = false;
    let timer = 0;
    let attempt = 0;
    const build = () => {
      if (dead || !series) return;
      const bars = engine.getBars();
      // Between a symbol or interval change and its bars the chart still holds the old ones: no field over those.
      const own = bars.length >= 2 && bars[0] === session.bars[0];
      const rows = series.rows;
      const field = own && rows.length >= 2 ? buildLiqField(bars, alignOi(bars.map((b) => b.timestamp), iv, rows), settings) : null;
      engine.setHeatmap(field, { visible: true, opacity, levels, style });
      if (series.none) return say({ status: 'none', label: source.label, note: 'No open interest for this symbol' });
      // How much history there is: of an exchange what it gave, of Hyperliquid what the box has recorded so far.
      const recorded = source.venue === 'hyperliquid';
      const first = recorded && series.recordedFrom ? series.recordedFrom : rows.length ? rows[0][0] : 0;
      const last = rows.length ? rows[rows.length - 1][0] : 0;
      const span = first > 0 && last - first >= 60_000 ? formatSpan(last - first) : '';
      const note = recorded ? (span ? `${span} recorded` : series.recordedFrom ? 'recording has just started' : 'recording starts now') : span || 'no history yet';
      say({ status: field && field.max > 0 ? 'ready' : !own ? 'loading' : 'empty', label: source.label, note });
    };
    const onShow = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', onShow);
      load();
    };
    const load = () => {
      window.clearTimeout(timer);
      if (dead) return;
      // A tab nobody looks at asks for nothing: the new samples are fetched when it is shown again.
      if (document.hidden) return document.addEventListener('visibilitychange', onShow);
      OpenInterest.get(source, period)
        .then((next) => {
          if (dead) return;
          attempt = 0;
          series = next;
          build();
          // The next sample: one request once it is due (an hour on for the hourly series).
          timer = window.setTimeout(load, Math.min(6 * 3_600_000, Math.max(20_000, OpenInterest.dueAt(source, next) - Date.now() + 2000 + Math.random() * 4000)));
        })
        .catch((err) => {
          if (dead) return;
          console.warn(`The open interest of ${source.label} could not be loaded`, err);
          if (!series || series.rows.length === 0) say({ status: 'error', label: source.label, note: 'Open interest could not be loaded' });
          // Asked again by itself a few times, as the chart's own load is: when the host opens again, or a minute on.
          if (attempt < 5) timer = window.setTimeout(load, Math.max(60_000, netRetryDelay(err, attempt++) ?? 0));
        });
    };
    engine.setHeatBuilder(build);
    if (series) build();
    else {
      engine.setHeatmap(null, { visible: true, opacity, levels, style });
      say({ status: 'loading', label: source.label, note: '' });
    }
    load();
    return () => {
      dead = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onShow);
      engine.setHeatBuilder(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liqKey, symbol, interval, ready, metaVersion, isReplayActive]);

  const meta = describeSymbol(symbol);
  const instByType = new Map(indicators.map((i) => [i.type, i]));
  const canvasOn = (type: string): boolean => {
    const inst = instByType.get(type);
    const def = indicatorDef(type);
    return !!inst && !!def && inst.visible && !unavailableReason(def, source);
  };
  const layerStyle = (type: string): React.CSSProperties => ({ opacity: instByType.get(type)?.opacity ?? 1 });
  const chart = ready ? overlayChart : null;
  const zonesOpacity = Math.min(
    instByType.get('SUPPLY_DEMAND')?.opacity ?? 1,
    instByType.get('LIQUIDITY_SWEEP')?.opacity ?? 1,
    instByType.get('PREMIUM_DISCOUNT')?.opacity ?? 1
  );
  const layer = 'pointer-events-none absolute inset-0';
  const precision = engineRef.current?.pricePrecision ?? precisionRef.current;
  const axisOnRight = settings.scales.placement !== 'left';
  const axisSide: React.CSSProperties = axisOnRight ? { right: 0 } : { left: 0 };
  const hoverClass = (mode: 'hover' | 'always' | 'hidden') =>
    mode === 'hidden' ? 'hidden' : mode === 'always' ? 'opacity-100' : 'opacity-0 group-hover/chart:opacity-100 focus-within:opacity-100';
  const indicatorCount = indicators.length;
  const drawingCount = menu?.drawings ?? 0;

  const menuPane = scaleMenu?.pane ?? 0;
  // TradingView keeps the two pre/post market rows in the menu and greys them where the chart has no such price
  // (`isPrePostMarketPricesAvailable` or its overnight twin).
  const prePostRows = sourceOf(symbol) === 'tv' && extraHoursRowsEnabled({ info: peekTvSymbol(symbol), interval, sessionId: sessionKey });
  const shownScale: PriceScaleMode = menuPane > 0 ? (engineRef.current?.paneScaleMode(menuPane) ?? 'normal') : scale;
  const selectScale = (mode: PriceScaleMode) => {
    setScaleMenu(null);
    if (menuPane > 0) {
      engineRef.current?.setPaneScaleMode(menuPane, mode === 'indexed' ? 'normal' : mode);
      return;
    }
    onSelectScale?.(mode);
  };

  return (
    <div
      className={cx('group/chart relative h-full w-full overflow-hidden bg-tv-bg', activeDrawingTool && 'cursor-crosshair')}
      onContextMenu={handleContextMenu}
      data-testid="chart"
      data-chart-id={id}
      data-symbol={symbol}
      data-interval={interval}
      data-loading={loading ? 'true' : 'false'}
    >
      <div ref={containerRef} className="h-full w-full" />

      <div className={layer} style={layerStyle('VP')}>
        <VolumeProfileOverlay chart={chart} profile={ov.profile} visible={canvasOn('VP')} />
      </div>
      <div className={layer} style={layerStyle('SMC')}>
        <SmcOverlay chart={chart} smcData={ov.smc} visible={canvasOn('SMC')} />
      </div>
      <div className={layer} style={{ opacity: zonesOpacity }}>
        <ZonesOverlay
          chart={chart}
          zonesData={ov.zones}
          showSupplyDemand={canvasOn('SUPPLY_DEMAND')}
          showSweeps={canvasOn('LIQUIDITY_SWEEP')}
          showPremiumDiscount={canvasOn('PREMIUM_DISCOUNT')}
        />
      </div>
      <div className={layer} style={layerStyle('CIPHER_A')}>
        <CipherAOverlay chart={chart} cipherAData={ov.cipherA} visible={canvasOn('CIPHER_A')} />
      </div>
      <div className={layer} style={layerStyle('KILLZONES')}>
        <KillzonesOverlay chart={chart} killzonesData={ov.killzones} visible={canvasOn('KILLZONES')} />
      </div>
      <div className={layer} style={layerStyle('AVWAP')}>
        <VwapOverlay chart={chart} vwapData={ov.vwap} visible={canvasOn('AVWAP')} />
      </div>
      <div className={layer} style={layerStyle('HTF_LEVELS')}>
        <HtfLevelsOverlay chart={chart} htfData={ov.htf} visible={canvasOn('HTF_LEVELS')} />
      </div>
      <div className={layer} style={layerStyle('NAKED_POC')}>
        <NakedPocOverlay chart={chart} nakedPocData={ov.nakedPoc} visible={canvasOn('NAKED_POC')} />
      </div>
      <div className={layer} style={layerStyle('DAILY_SVP')}>
        <SessionVolumeOverlay chart={chart} sessionData={ov.session} visible={canvasOn('DAILY_SVP')} />
      </div>
      <FrvpOverlay
        chart={chart}
        range={frvpRange}
        profile={frvpResult}
        visible={!!frvpRange}
        onClear={() => {
          setFrvpRange(null);
          setFrvpResult(null);
        }}
      />

      <DrawingChrome
        chartId={id}
        interval={interval}
        ui={drawingUi}
        setUi={setDrawingUi}
        hostRef={containerRef}
        compact={compact}
        onCreateAlert={onCreateAlert}
        onOpenObjectTree={onOpenObjectTree}
      />

      <ChartContent controller={() => controllerRef.current} hostRef={containerRef} focused={focused} tool={activeDrawingTool} onDone={() => onDrawingDone?.()} />

      <ChartLegend
        engineRef={engineRef}
        bus={legendBus}
        hoverRef={hoverRef}
        symbol={symbol}
        interval={interval}
        indicators={indicators}
        compact={compact}
        multi={multi}
        settings={settings}
        axisWidth={axisWidth}
        axis2Width={axis2Width}
        compareErrors={compareErrors}
        onOpenSymbolSearch={onOpenSymbolSearch}
        onOpenIntervalDialog={onOpenIntervalDialog}
        onOpenSymbolSettings={onOpenSettings ? () => onOpenSettings('symbol') : undefined}
        seriesHidden={!!hidden}
        onToggleSeries={onToggleHidden}
        seriesSelected={seriesSelected}
        onSelectSeries={() => setSeriesSelected(true)}
        seriesMenuOpen={seriesMenu?.from === 'legend'}
        onSeriesMenu={(button) => {
          // The same button closes its menu; the menu hangs 3px under it, from its left edge (TradingView's _calcNewPosition).
          if (seriesMenu?.from === 'legend') {
            setSeriesMenu(null);
            return;
          }
          const r = button.getBoundingClientRect();
          const bars = engineRef.current?.getViewBars() ?? [];
          const last = bars.length > 0 ? bars[bars.length - 1].close : null;
          setSeriesSelected(true);
          setSeriesMenu({ x: r.left, y: r.bottom + 3, price: last, from: 'legend' });
        }}
        onToggleVisible={onToggleIndicator}
        onOpenSettings={onOpenIndicatorSettings}
        onRemove={onRemoveIndicator}
        onMove={onMoveIndicator}
        onTogglePane={togglePane}
      />

      {/* Quote currency at the top of the price scale ("Currency and Unit"); a collapsed main pane has none, as on TradingView. */}
      <div
        className={cx(
          'pointer-events-none absolute top-[3px] z-20 flex justify-center transition-opacity',
          hoverClass(settings.scales.currencyUnit),
          engineRef.current && (engineRef.current.paneCollapsed(0) || engineRef.current.paneHidden(0)) && 'hidden'
        )}
        style={{ ...axisSide, width: axisWidth }}
        data-testid="scale-currency" data-snapshot-skip=""
      >
        <span className="rounded-[4px] bg-tv-bg px-[5px] text-[12px] leading-[18px] text-tv-dim">{meta.quote || 'USD'}</span>
      </div>

      {/* Scale mode buttons under the price axis, and the scale menu in the corner. */}
      <div
        className={cx('absolute bottom-[28px] z-20 flex justify-center gap-px pb-1 transition-opacity', hoverClass(settings.scales.scaleModes))}
        style={{ ...axisSide, width: axisWidth }}
      >
        <button
          type="button"
          className={cx('flex h-[22px] w-[22px] items-center justify-center rounded-[4px] text-[13px] hover:bg-tv-hover', autoScale ? 'text-tv-accent' : 'text-tv-dim')}
          data-tip="Toggle auto scale"
          data-tip-side="left"
          aria-label="Toggle auto scale"
          aria-pressed={autoScale}
          data-testid="scale-auto" data-snapshot-skip=""
          onClick={toggleAuto}
        >
          A
        </button>
        <button
          type="button"
          className={cx('flex h-[22px] w-[22px] items-center justify-center rounded-[4px] text-[13px] hover:bg-tv-hover', scale === 'log' ? 'text-tv-accent' : 'text-tv-dim')}
          data-tip="Toggle log scale"
          data-tip-side="left"
          aria-label="Toggle log scale"
          aria-pressed={scale === 'log'}
          data-testid="scale-log" data-snapshot-skip=""
          onClick={() => onSelectScale?.(scale === 'log' ? 'normal' : 'log')}
        >
          L
        </button>
      </div>
      <button
        ref={scaleButtonRef}
        type="button"
        className="absolute bottom-0 z-20 flex h-[28px] items-center justify-center text-tv-dim hover:text-white"
        style={{ ...axisSide, width: axisWidth }}
        aria-label="Price scale settings"
        data-testid="scale-menu-button" data-snapshot-skip=""
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setScaleMenu((m) => (m ? null : { x: r.right - 250, y: r.top - 8 }));
        }}
      >
        <TvIcon name="settings" size={22} />
      </button>

      {/* Navigation buttons */}
      {!loading && !compact && (
        <div
          className={cx(
            'pointer-events-none absolute bottom-[44px] left-0 z-20 flex justify-center transition-opacity',
            hoverClass(settings.canvas.navigation)
          )}
          style={{ right: axisOnRight ? axisWidth : axis2Width, left: axisOnRight ? axis2Width : axisWidth }}
          data-testid="chart-navigation" data-snapshot-skip=""
        >
          <div className="pointer-events-auto flex items-center gap-1">
            {(
              [
                ['zoomOut', 'Zoom out', () => engineRef.current?.zoom(1 / 1.25)],
                ['zoomIn', 'Zoom in', () => engineRef.current?.zoom(1.25)],
                ['scrollLeft', 'Scroll to the left', () => engineRef.current?.scrollBars(-20)],
                ['scrollRight', 'Scroll to the right', () => engineRef.current?.scrollBars(20)],
                ['resetView', 'Reset chart view', resetView],
              ] as const
            ).map(([icon, label, run]) => (
              <button
                key={icon}
                type="button"
                className="flex h-[26px] w-[26px] items-center justify-center rounded-[6px] border border-tv-border bg-tv-bg text-tv-dim hover:bg-tv-hover hover:text-white"
                data-tip={label}
                data-tip-side="top"
                aria-label={label}
                onClick={run}
              >
                <TvIcon name={icon} size={18} />
              </button>
            ))}
          </div>
        </div>
      )}

      {frvpPendingStart !== null && (
        <div className="tv-toast pointer-events-none absolute left-1/2 top-12 z-30 -translate-x-1/2 !py-1.5">
          Start bar set. Click the end bar to finish the fixed range.
        </div>
      )}

      {isReplayActive && (
        <div
          className="tv-toast pointer-events-none absolute bottom-[72px] left-1/2 z-20 max-w-[calc(100%-16px)] -translate-x-1/2 !py-1.5"
          data-testid="replay-banner"
        >
          <span className="h-2 w-2 flex-none rounded-full bg-tv-accent" />
          {replayEngine.isReplaying
            ? `Replay: ${replayEngine.getVisibleBars().length} bars shown. Click a bar to jump there.`
            : 'Replay: click a bar to choose the starting point.'}
        </div>
      )}

      {loading && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-tv-bg/60" data-testid="chart-loading">
          <Spinner />
        </div>
      )}

      {error && !loading && (
        <div className="absolute inset-0 z-20 flex items-center justify-center" data-testid="chart-error">
          <div className="tv-dialog flex max-w-[320px] flex-col items-center gap-3 px-5 py-4 text-center">
            <span className="text-[14px] text-tv-text">{error}</span>
            <button type="button" className="tv-secondary" onClick={() => setReloadNonce((n) => n + 1)}>
              Try again
            </button>
          </div>
        </div>
      )}

      {!atRealtime && !loading && !isReplayActive && (
        <button
          type="button"
          onClick={() => engineRef.current?.scrollToRealtime()}
          data-tip="Scroll to the most recent bar"
          data-tip-side="left"
          aria-label="Scroll to the most recent bar"
          data-testid="to-realtime" data-snapshot-skip=""
          className="absolute bottom-[38px] z-20 flex h-[26px] w-[26px] items-center justify-center rounded-[6px] border border-tv-border bg-tv-bg text-tv-dim hover:bg-tv-hover hover:text-white"
          style={axisOnRight ? { right: axisWidth + 8 } : { right: 8 }}
        >
          <TvIcon name="toRealtime" size={18} />
        </button>
      )}

      {/* TradingView's chart menu, without the trading rows: Reset chart view shows only once the view was moved. */}
      <ChartMenu
        menu={menu}
        precision={precision}
        onCreateAlert={onCreateAlert}
        meta={meta}
        drawingCount={drawingCount}
        frvpRange={frvpRange}
        onRemoveAllIndicators={onRemoveAllIndicators}
        indicatorCount={indicatorCount}
        onOpenObjectTree={onOpenObjectTree}
        setMenu={setMenu}
        resetView={resetView}
        clearDrawings={clearDrawings}
        onOpenSettings={onOpenSettings}
      />

      {/* TradingView's menu of the main series (legend "More", right click on the series). */}
      <SeriesMenu
        open={!!seriesMenu}
        onClose={() => setSeriesMenu(null)}
        point={seriesMenu}
        symbol={symbol}
        price={seriesMenu?.price ?? null}
        precision={precision}
        hidden={!!hidden}
        scaleSide={axisOnRight ? 'right' : 'left'}
        order={engineRef.current?.mainOrder() ?? { front: false, back: false, forward: false, backward: false }}
        move={{ paneAbove: false, paneBelow: (engineRef.current?.chart.panes().length ?? 1) > 1, shared: (engineRef.current?.mainOrder().count ?? 1) > 1 }}
        onAlert={onCreateAlert}
        onIndicators={onOpenIndicators}
        onSymbolInfo={() => setSymbolInfoOpen(true)}
        onPaste={() => controllerRef.current?.paste()}
        onOrder={(op) => {
          const engine = engineRef.current;
          if (!engine) return;
          engine.orderMain(op);
          onMainOrder?.(engine.mainOrder().index);
        }}
        onPinScale={(side) => chartSettings.update((s) => void (s.scales.placement = side))}
        onToggleHidden={() => onToggleHidden?.()}
        onTextNote={addTextNote}
        onCreateList={() => setCreateListOpen(true)}
        onSettings={onOpenSettings ? () => onOpenSettings('symbol') : undefined}
      />
      {symbolInfoOpen && <SymbolInfoModal symbol={symbol} precision={precision} onClose={() => setSymbolInfoOpen(false)} />}
      {createListOpen && (
        <NameDialog
          title="Create watchlist"
          label="New watchlist name"
          initial=""
          action="Create"
          testId="wl-create-dialog"
          onSubmit={(name) => {
            Watchlists.create(name, [{ id: 'first', title: '', symbols: [symbol] }]);
          }}
          onClose={() => setCreateListOpen(false)}
        />
      )}

      {/* TradingView's menu of the legend: checkable parts of the status line, then its settings. */}
      <LegendMenu legendMenu={legendMenu} setLegendMenu={setLegendMenu} indicators={indicators} onOpenSettings={onOpenSettings} settings={settings} />

      {/* TradingView's price scale menu. */}
      <ScaleMenu
        scaleMenu={scaleMenu}
        autoScale={autoScale}
        settings={settings}
        shownScale={shownScale}
        menuPane={menuPane}
        scale={scale}
        axisOnRight={axisOnRight}
        prePostRows={prePostRows}
        setScaleMenu={setScaleMenu}
        onToggleAuto={toggleAuto}
        selectScale={selectScale}
        onOpenSettings={onOpenSettings}
      />
    </div>
  );
};
