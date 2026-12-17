import { readJson, writeJson } from '../lib/store';
import { normalizeInterval } from '../lib/intervals';
import { DEFAULT_INDICATORS, migrateLegacyInstances, sanitizeInstances } from '../lib/indicators';
import { resolveInterval } from './marketIntervals';
import type {
  ChartPanelConfig,
  IndicatorInstance,
  PriceAlert,
  PriceScaleMode,
  RightPanelId,
  TimezoneMode,
  WatchlistSection,
} from '../types';

/** Saved workspace state (localStorage). Everything falls back to a sane default. */

const KEYS = {
  panels: 'openview_panels_v1',
  activeChart: 'openview_active_chart',
  indicators: 'openview_indicators_v2',
  legacyIndicators: 'openview_active_indicators',
  favIntervals: 'openview_fav_intervals',
  favIndicators: 'openview_fav_indicators',
  watchlist: 'openview_watchlist_v2',
  hlSeeded: 'openview_watchlist_hl_seeded',
  alerts: 'openview_alerts_v1',
  timezone: 'openview_timezone',
  rightPanel: 'openview_right_panel',
};

const DEFAULT_PANELS: ChartPanelConfig[] = [
  { id: 'chart-1', symbol: 'BTCUSDT', interval: '15m' },
  { id: 'chart-2', symbol: 'ETHUSDT', interval: '15m' },
  { id: 'chart-3', symbol: 'HL:HYPE', interval: '15m' },
  { id: 'chart-4', symbol: 'SOLUSDT', interval: '15m' },
];

const DEFAULT_FAV_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'];

const DEFAULT_WATCHLIST: WatchlistSection[] = [
  {
    id: 'binance',
    title: 'Binance spot',
    symbols: [
      'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT',
      'ADAUSDT', 'AVAXUSDT', 'NEARUSDT', 'SUIUSDT', 'PEPEUSDT', 'LINKUSDT',
    ],
  },
  { id: 'hyperliquid', title: 'Hyperliquid perps', symbols: ['HL:BTC', 'HL:ETH', 'HL:SOL', 'HL:HYPE'] },
];

const SCALES: PriceScaleMode[] = ['normal', 'log', 'percent', 'indexed'];

/** What "Reset saved settings" leaves: the code this browser is signed in with and where it finds the box. */
const SIGN_IN_KEYS = ['openview_account_v1', 'openview_alerts_service_v1', 'openview_markets_service_v1'];

function rawItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * The main pane's stretch factor of a chart saved before the pane pins (the first chart that has one): the indicator
 * list is read with it once, then the panels are saved without it.
 */
function legacyMainStretch(): number | undefined {
  const saved = readJson<Array<{ mainStretch?: unknown }> | null>(KEYS.panels, null);
  if (!Array.isArray(saved)) return undefined;
  for (const panel of saved) {
    const factor = panel?.mainStretch;
    if (typeof factor === 'number' && isFinite(factor) && factor > 0) return factor;
  }
  return undefined;
}

function stringList(key: string, fallback: string[]): string[] {
  const raw = readJson<unknown>(key, null);
  if (!Array.isArray(raw)) return fallback;
  return raw.filter((v): v is string => typeof v === 'string');
}

/** Sent to every chart of the page when the Auto preference changes. */
export const AUTO_SCALE_EVENT = 'openview:auto-scale-pref';

export const Prefs = {
  getPanels(): ChartPanelConfig[] {
    const saved = readJson<ChartPanelConfig[] | null>(KEYS.panels, null);
    const legacySymbol = rawItem('openview_current_symbol');
    const legacyInterval = rawItem('openview_current_interval');
    return DEFAULT_PANELS.map((d, i) => {
      const s = Array.isArray(saved) ? saved.find((p) => p && p.id === d.id) : undefined;
      let symbol = s && typeof s.symbol === 'string' && s.symbol ? s.symbol : d.symbol;
      let interval = s && typeof s.interval === 'string' ? s.interval : d.interval;
      if (!s && i === 0) {
        if (legacySymbol) symbol = legacySymbol;
        if (legacyInterval) interval = legacyInterval;
      }
      const scale = s && s.scale && SCALES.includes(s.scale) ? s.scale : 'normal';
      return {
        id: d.id,
        symbol,
        interval: resolveInterval(symbol, normalizeInterval(interval)),
        scale,
        ...(s && s.hidden === true ? { hidden: true } : null),
        ...(s && typeof s.mainOrder === 'number' && isFinite(s.mainOrder) && s.mainOrder >= 0 ? { mainOrder: Math.round(s.mainOrder) } : null),
      };
    });
  },
  setPanels(panels: ChartPanelConfig[]): void {
    writeJson(KEYS.panels, panels);
  },

  getActiveChart(): string {
    const id = rawItem(KEYS.activeChart);
    return id && DEFAULT_PANELS.some((p) => p.id === id) ? id : 'chart-1';
  },
  setActiveChart(id: string): void {
    try {
      localStorage.setItem(KEYS.activeChart, id);
    } catch {
      /* storage unavailable */
    }
  },

  getIndicators(): IndicatorInstance[] {
    const saved = sanitizeInstances(readJson<unknown>(KEYS.indicators, null), legacyMainStretch());
    if (saved) return saved;
    const legacy = migrateLegacyInstances(readJson<unknown>(KEYS.legacyIndicators, null));
    if (legacy && legacy.length > 0) return legacy;
    return DEFAULT_INDICATORS.map((i) => ({ ...i }));
  },
  setIndicators(list: IndicatorInstance[]): void {
    writeJson(KEYS.indicators, list);
  },

  getFavIntervals(): string[] {
    const list = stringList(KEYS.favIntervals, DEFAULT_FAV_INTERVALS).map((v) => normalizeInterval(v));
    return [...new Set(list)];
  },
  setFavIntervals(list: string[]): void {
    writeJson(KEYS.favIntervals, list);
  },

  /** "Drawings panel" of the main menu: whether the left toolbar is shown. */
  getDrawingsPanel(): boolean {
    return rawItem('openview_drawings_panel') !== '0';
  },
  setDrawingsPanel(show: boolean): void {
    try {
      localStorage.setItem('openview_drawings_panel', show ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  },
  /**
   * The price scale's Auto, for every chart and every device: off stays off through symbol and
   * interval changes, Reset chart view and reloads until it is switched on again. TradingView keeps it per chart.
   */
  getAutoScale(): boolean {
    return rawItem('openview_auto_scale') !== '0';
  },
  setAutoScale(on: boolean): void {
    try {
      localStorage.setItem('openview_auto_scale', on ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
    window.dispatchEvent(new CustomEvent(AUTO_SCALE_EVENT, { detail: on }));
  },
  getKeepDrawing(): boolean {
    return rawItem('openview_keep_drawing') === '1';
  },
  setKeepDrawing(keep: boolean): void {
    try {
      localStorage.setItem('openview_keep_drawing', keep ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  },
  /** Custom intervals added through "Add custom interval…". */
  getCustomIntervals(): string[] {
    return [...new Set(stringList('openview_custom_intervals', []).map((v) => normalizeInterval(v)))];
  },
  setCustomIntervals(list: string[]): void {
    writeJson('openview_custom_intervals', list);
  },
  /** Sections of the interval menu the user collapsed. */
  getCollapsedIntervalGroups(): string[] {
    return stringList('openview_interval_groups_collapsed', []);
  },
  setCollapsedIntervalGroups(list: string[]): void {
    writeJson('openview_interval_groups_collapsed', list);
  },

  getFavIndicators(): string[] {
    return stringList(KEYS.favIndicators, []);
  },
  setFavIndicators(list: string[]): void {
    writeJson(KEYS.favIndicators, list);
  },

  getWatchlist(): WatchlistSection[] {
    const raw = readJson<WatchlistSection[] | null>(KEYS.watchlist, null);
    if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_WATCHLIST.map((s) => ({ ...s, symbols: [...s.symbols] }));
    const out: WatchlistSection[] = [];
    for (const s of raw) {
      if (!s || typeof s.id !== 'string' || !Array.isArray(s.symbols)) continue;
      out.push({
        id: s.id,
        title: typeof s.title === 'string' ? s.title : s.id,
        symbols: [...new Set(s.symbols.filter((v) => typeof v === 'string' && v))],
        collapsed: !!s.collapsed,
      });
    }
    return out.length > 0 ? out : DEFAULT_WATCHLIST.map((s) => ({ ...s, symbols: [...s.symbols] }));
  },
  setWatchlist(list: WatchlistSection[]): void {
    writeJson(KEYS.watchlist, list);
  },
  isHlSeeded(): boolean {
    return rawItem(KEYS.hlSeeded) === '1';
  },
  markHlSeeded(): void {
    try {
      localStorage.setItem(KEYS.hlSeeded, '1');
    } catch {
      /* storage unavailable */
    }
  },
  clearHlSeeded(): void {
    try {
      localStorage.removeItem(KEYS.hlSeeded);
    } catch {
      /* storage unavailable */
    }
  },

  getAlerts(): PriceAlert[] {
    const raw = readJson<PriceAlert[] | null>(KEYS.alerts, null);
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (a) => a && typeof a.id === 'string' && typeof a.symbol === 'string' && typeof a.targetPrice === 'number'
    );
  },
  setAlerts(list: PriceAlert[]): void {
    writeJson(KEYS.alerts, list);
  },

  /** Time zone choice of the versions before the chart settings dialog ('utc' / 'local'); null when never set. */
  getLegacyTimezone(): 'utc' | 'local' | null {
    const v = rawItem(KEYS.timezone);
    return v === 'utc' || v === 'local' ? v : null;
  },
  getTimezone(): TimezoneMode {
    return rawItem(KEYS.timezone) === 'utc' ? 'utc' : 'local';
  },
  setTimezone(mode: TimezoneMode): void {
    try {
      localStorage.setItem(KEYS.timezone, mode);
    } catch {
      /* storage unavailable */
    }
  },

  getRightPanel(): RightPanelId | null {
    const v = rawItem(KEYS.rightPanel);
    if (v === 'none') return null;
    if (v === 'alerts' || v === 'details' || v === 'watchlist' || v === 'objects') return v;
    // Older versions stored only open / closed.
    return rawItem('openview_watchlist_open') === 'false' ? null : 'watchlist';
  },
  setRightPanel(panel: RightPanelId | null): void {
    try {
      localStorage.setItem(KEYS.rightPanel, panel ?? 'none');
    } catch {
      /* storage unavailable */
    }
  },

  /**
   * Forget every saved OpenView setting. The browser stays signed in with its code (and keeps what it knows of the
   * box's copy), so the removal is one more change of the setup: it reaches the box and the account's other devices.
   */
  resetAll(): void {
    try {
      const drop: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('openview_') && !SIGN_IN_KEYS.includes(key) && !key.startsWith('openview_sync_')) drop.push(key);
      }
      drop.forEach((k) => localStorage.removeItem(k));
    } catch {
      /* storage unavailable */
    }
  },
};