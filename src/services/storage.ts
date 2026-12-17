import type { ChartType } from '../types';

/**
 * LocalStorage Persistence Service for OpenView
 * Handles active indicators, timeframe, symbol, chart preferences, and drawing overlays per symbol.
 */

const STORAGE_KEYS = {
  ACTIVE_INDICATORS: 'openview_active_indicators',
  CURRENT_INTERVAL: 'openview_current_interval',
  CURRENT_SYMBOL: 'openview_current_symbol',
  CHART_TYPE: 'openview_chart_type',
  WATCHLIST_OPEN: 'openview_watchlist_open',
  GRID_LAYOUT: 'openview_grid_layout',
  DRAWINGS_PREFIX: 'openview_drawings_',
  OPENROUTER_API_KEY: 'openview_openrouter_api_key',
  AI_BRAIN_MODEL: 'openview_ai_brain_model',
  AI_JEV_MODEL: 'openview_ai_jev_model',
  AI_SAVED_PLANS: 'openview_ai_saved_plans',
  AI_AUTO_SENTINEL: 'openview_ai_auto_sentinel',
};

// Default setup: user's requested 3-indicator setup
const DEFAULT_INDICATORS = ['DAILY_SVP', 'CIPHER_B', 'SUPPLY_DEMAND'];
const DEFAULT_INTERVAL = '15m';
const DEFAULT_SYMBOL = 'BTCUSDT';

interface SavedOverlay {
  name: string;
  points: Array<{
    timestamp?: number;
    dataIndex?: number;
    value?: number;
  }>;
  styles?: any;
  lock?: boolean;
  extendData?: any;
  symbol?: string;
}

export const StorageService = {
  // --- Active Indicators ---
  getActiveIndicators(): string[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.ACTIVE_INDICATORS);
      if (!raw) return DEFAULT_INDICATORS;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_INDICATORS;
    } catch {
      return DEFAULT_INDICATORS;
    }
  },

  setActiveIndicators(indicators: string[]): void {
    try {
      localStorage.setItem(STORAGE_KEYS.ACTIVE_INDICATORS, JSON.stringify(indicators));
    } catch (err) {
      console.warn('StorageService: failed to save active indicators', err);
    }
  },

  // --- Interval / Timeframe ---
  getCurrentInterval(): string {
    try {
      return localStorage.getItem(STORAGE_KEYS.CURRENT_INTERVAL) || DEFAULT_INTERVAL;
    } catch {
      return DEFAULT_INTERVAL;
    }
  },

  setCurrentInterval(interval: string): void {
    try {
      localStorage.setItem(STORAGE_KEYS.CURRENT_INTERVAL, interval);
    } catch (err) {
      console.warn('StorageService: failed to save interval', err);
    }
  },

  // --- Symbol ---
  getCurrentSymbol(): string {
    try {
      return localStorage.getItem(STORAGE_KEYS.CURRENT_SYMBOL) || DEFAULT_SYMBOL;
    } catch {
      return DEFAULT_SYMBOL;
    }
  },

  setCurrentSymbol(symbol: string): void {
    try {
      localStorage.setItem(STORAGE_KEYS.CURRENT_SYMBOL, symbol);
    } catch (err) {
      console.warn('StorageService: failed to save symbol', err);
    }
  },

  // --- Chart Type ---
  getChartType(): string {
    try {
      return localStorage.getItem(STORAGE_KEYS.CHART_TYPE) || 'candle_solid';
    } catch {
      return 'candle_solid';
    }
  },

  setChartType(chartType: string): void {
    try {
      localStorage.setItem(STORAGE_KEYS.CHART_TYPE, chartType);
    } catch (err) {
      console.warn('StorageService: failed to save chart type', err);
    }
  },

  // --- Watchlist Sidebar Open/Closed ---
  getWatchlistOpen(): boolean {
    try {
      const val = localStorage.getItem(STORAGE_KEYS.WATCHLIST_OPEN);
      return val !== null ? val === 'true' : true;
    } catch {
      return true;
    }
  },

  setWatchlistOpen(open: boolean): void {
    try {
      localStorage.setItem(STORAGE_KEYS.WATCHLIST_OPEN, String(open));
    } catch (err) {
      console.warn('StorageService: failed to save watchlist open state', err);
    }
  },

  // --- Grid Layout ---
  getGridLayout(): string {
    try {
      return localStorage.getItem(STORAGE_KEYS.GRID_LAYOUT) || '1x1';
    } catch {
      return '1x1';
    }
  },

  setGridLayout(layout: string): void {
    try {
      localStorage.setItem(STORAGE_KEYS.GRID_LAYOUT, layout);
    } catch (err) {
      console.warn('StorageService: failed to save grid layout', err);
    }
  },

  // --- Drawings per Symbol ---
  getDrawings(symbol: string, currentPrice?: number): SavedOverlay[] {
    try {
      const key = `${STORAGE_KEYS.DRAWINGS_PREFIX}${symbol}`;
      const raw = localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];

      // Filter out any overlays that were accidentally saved with mismatched symbols or prices
      const sanitized = parsed.filter((item: SavedOverlay) => {
        // Discard if stamped with a different symbol
        if (item.symbol && item.symbol !== symbol) return false;
        if (!item.points || item.points.length === 0) return true;

        if (typeof currentPrice === 'number' && currentPrice > 0) {
          const isOutlier = item.points.some((p) => {
            if (typeof p.value !== 'number' || isNaN(p.value)) return false;
            // Reject if drawing price is > 2.5x or < 0.4x of current live price
            return p.value > currentPrice * 2.5 || p.value < currentPrice * 0.4;
          });
          return !isOutlier;
        }

        return true;
      });

      if (sanitized.length !== parsed.length) {
        localStorage.setItem(key, JSON.stringify(sanitized));
      }
      return sanitized;
    } catch {
      return [];
    }
  },

  setDrawings(symbol: string, overlays: SavedOverlay[]): void {
    try {
      const key = `${STORAGE_KEYS.DRAWINGS_PREFIX}${symbol}`;
      localStorage.setItem(key, JSON.stringify(overlays));
    } catch (err) {
      console.warn(`StorageService: failed to save drawings for ${symbol}`, err);
    }
  },

  clearDrawings(symbol: string): void {
    try {
      const key = `${STORAGE_KEYS.DRAWINGS_PREFIX}${symbol}`;
      localStorage.removeItem(key);
    } catch (err) {
      console.warn(`StorageService: failed to clear drawings for ${symbol}`, err);
    }
  },

  // --- AI Copilot Settings ---
  getOpenRouterKey(): string {
    try {
      return localStorage.getItem(STORAGE_KEYS.OPENROUTER_API_KEY) || '';
    } catch {
      return '';
    }
  },

  setOpenRouterKey(key: string): void {
    try {
      localStorage.setItem(STORAGE_KEYS.OPENROUTER_API_KEY, key);
    } catch (err) {
      console.warn('StorageService: failed to save OpenRouter key', err);
    }
  },

  getBrainModel(): string {
    try {
      return localStorage.getItem(STORAGE_KEYS.AI_BRAIN_MODEL) || 'claude-sonnet-4-5';
    } catch {
      return 'claude-sonnet-4-5';
    }
  },

  setBrainModel(model: string): void {
    try {
      localStorage.setItem(STORAGE_KEYS.AI_BRAIN_MODEL, model);
    } catch (err) {
      console.warn('StorageService: failed to save Brain model', err);
    }
  },

  getJevModel(): string {
    try {
      return localStorage.getItem(STORAGE_KEYS.AI_JEV_MODEL) || 'jev-1.13-free';
    } catch {
      return 'jev-1.13-free';
    }
  },

  setJevModel(model: string): void {
    try {
      localStorage.setItem(STORAGE_KEYS.AI_JEV_MODEL, model);
    } catch (err) {
      console.warn('StorageService: failed to save Jev model', err);
    }
  },

  getSavedPlans(): any[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.AI_SAVED_PLANS);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  },

  setSavedPlans(plans: any[]): void {
    try {
      localStorage.setItem(STORAGE_KEYS.AI_SAVED_PLANS, JSON.stringify(plans));
    } catch (err) {
      console.warn('StorageService: failed to save AI plans', err);
    }
  },

  getAutoSentinel(): boolean {
    try {
      return localStorage.getItem(STORAGE_KEYS.AI_AUTO_SENTINEL) === 'true';
    } catch {
      return false;
    }
  },

  setAutoSentinel(enabled: boolean): void {
    try {
      localStorage.setItem(STORAGE_KEYS.AI_AUTO_SENTINEL, String(enabled));
    } catch (err) {
      console.warn('StorageService: failed to save Auto Sentinel flag', err);
    }
  },
};

const CHART_TYPES: ChartType[] = ['bars', 'candles', 'hollow', 'line', 'lineMarkers', 'stepLine', 'area', 'baseline', 'columns', 'highLow', 'heikin'];
/** Chart types saved by the klinecharts versions. */
const LEGACY_CHART_TYPES: Record<string, ChartType> = {
  candle_solid: 'candles',
  candle_stroke: 'hollow',
  candle_up_stroke: 'hollow',
  candle_down_stroke: 'hollow',
  ohlc: 'bars',
};

/** The chart type the last visit left, read with the names the klinecharts versions saved it under. */
export function savedChartType(): ChartType {
  const raw = StorageService.getChartType();
  if ((CHART_TYPES as string[]).includes(raw)) return raw as ChartType;
  return LEGACY_CHART_TYPES[raw] ?? 'candles';
}
