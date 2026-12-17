import { useSyncExternalStore } from 'react';
import { readJson, writeJson } from './store';
import { UTC_ZONE } from './timezones';

/**
 * Chart settings: what TradingView's Settings dialog edits (Symbol, Status
 * line, Scales and lines, Canvas). The defaults are TradingView's own dark
 * theme values, taken from ref/tv/localstorage.json (`tradingview.chartproperties`).
 */

export type ButtonsVisibility = 'hover' | 'always' | 'hidden';
/** 0 solid, 1 dotted, 2 dashed (TradingView's line style numbers). */
export type TvLineStyle = 0 | 1 | 2;

export interface ChartSettings {
  symbol: {
    colorBarsOnPrevClose: boolean;
    body: boolean;
    borders: boolean;
    wick: boolean;
    upColor: string;
    downColor: string;
    borderUpColor: string;
    borderDownColor: string;
    wickUpColor: string;
    wickDownColor: string;
    lineColor: string;
    lineWidth: number;
    areaTop: string;
    areaBottom: string;
    baselineTopLine: string;
    baselineBottomLine: string;
    baselineLevel: number;
    /** Background of the bars before and after the regular hours on an extended-hours chart ("Pre/post market hours background"). */
    preMarketBg: string;
    postMarketBg: string;
    /** Decimals of the price; null follows the instrument. */
    precision: number | null;
    timezone: string;
  };
  statusLine: {
    logo: boolean;
    title: boolean;
    titleMode: 'description' | 'ticker' | 'both';
    marketStatus: boolean;
    ohlc: boolean;
    barChange: boolean;
    volume: boolean;
    lastDayChange: boolean;
    indTitles: boolean;
    indInputs: boolean;
    indValues: boolean;
    background: boolean;
    /** 0..100, TradingView's "transparency". */
    backgroundTransparency: number;
  };
  scales: {
    /** The quote currency tag at the top of the price scale. */
    currencyUnit: ButtonsVisibility;
    scaleModes: ButtonsVisibility;
    placement: 'auto' | 'left' | 'right';
    /** Price scale drawn upside down (Alt + I). */
    invert: boolean;
    /** Auto scale fits the price series only, whatever the indicators on its scale do. */
    priceChartOnly: boolean;
    noOverlap: boolean;
    plusButton: boolean;
    countdown: boolean;
    /** Last price: "valueLine" (value and line), "value", "line" or "hidden". */
    symbolLabel: 'valueLine' | 'value' | 'line' | 'hidden';
    priceLineColor: string;
    /** What the last price label prints: the scale's value, or the price with its percent change. */
    symbolValueMode: 'scale' | 'pricePercent';
    /** Indicator last values on the scale. */
    indLabel: 'value' | 'hidden';
    /** Highest high and lowest low of the bars on screen. */
    highLowLabel: 'valueLine' | 'value' | 'line' | 'hidden';
    highLowColor: string;
    /**
     * The pre-market, post-market or overnight price of a stock while that session runs: its label on the scale
     * (TradingView's `showPrePostMarketPriceLabel`) and its dotted line (`prePostMarket.visible`), each session in
     * its colour.
     */
    prePostLabel: 'valueLine' | 'value' | 'line' | 'hidden';
    preMarketColor: string;
    postMarketColor: string;
    overnightMarketColor: string;
    dayOfWeek: boolean;
    dateFormat: string;
    hours: '24' | '12';
    /** An interval change keeps the time at the left edge of the chart instead of going back to the last bar. */
    saveLeftEdge: boolean;
    /** Lets the bars get thinner than half a pixel when zooming out. */
    extendedZoomOut: boolean;
  };
  canvas: {
    backgroundType: 'solid' | 'gradient';
    background: string;
    gradientTop: string;
    gradientBottom: string;
    vertGrid: boolean;
    vertGridColor: string;
    vertGridStyle: TvLineStyle;
    horzGrid: boolean;
    horzGridColor: string;
    horzGridStyle: TvLineStyle;
    crosshairColor: string;
    crosshairStyle: TvLineStyle;
    crosshairWidth: number;
    /** Symbol and interval in large type behind the bars. */
    watermarkMode: 'hidden' | 'replay' | 'always';
    watermarkColor: string;
    textColor: string;
    fontSize: number;
    scaleLineColor: string;
    navigation: ButtonsVisibility;
    paneButtons: ButtonsVisibility;
    marginTop: number;
    marginBottom: number;
    /** Empty bars to the right of the last bar. */
    marginRight: number;
  };
}

const DEFAULT_CHART_SETTINGS: ChartSettings = {
  symbol: {
    colorBarsOnPrevClose: false,
    body: true,
    borders: true,
    wick: true,
    upColor: '#089981',
    downColor: '#F23645',
    borderUpColor: '#089981',
    borderDownColor: '#F23645',
    wickUpColor: '#089981',
    wickDownColor: '#F23645',
    lineColor: '#2962FF',
    lineWidth: 2,
    areaTop: 'rgba(41, 98, 255, 0.28)',
    areaBottom: 'rgba(41, 98, 255, 0)',
    baselineTopLine: '#089981',
    baselineBottomLine: '#F23645',
    baselineLevel: 50,
    // TradingView's `sessionHighlight.backgrounds`: #FF9800 and tv-blue-500 at transparency 92.
    preMarketBg: 'rgba(255, 152, 0, 0.08)',
    postMarketBg: 'rgba(41, 98, 255, 0.08)',
    precision: null,
    timezone: UTC_ZONE,
  },
  statusLine: {
    logo: true,
    title: true,
    titleMode: 'description',
    marketStatus: true,
    ohlc: true,
    barChange: true,
    volume: false,
    lastDayChange: false,
    indTitles: true,
    indInputs: true,
    indValues: true,
    background: true,
    backgroundTransparency: 50,
  },
  scales: {
    currencyUnit: 'hover',
    scaleModes: 'hover',
    placement: 'auto',
    invert: false,
    priceChartOnly: false,
    noOverlap: true,
    plusButton: true,
    countdown: true,
    symbolLabel: 'valueLine',
    priceLineColor: '',
    symbolValueMode: 'scale',
    indLabel: 'value',
    highLowLabel: 'hidden',
    highLowColor: '',
    prePostLabel: 'valueLine',
    preMarketColor: '#fb8c00',
    postMarketColor: '#2962ff',
    overnightMarketColor: '#8e24aa',
    dayOfWeek: true,
    dateFormat: "dd MMM 'yy",
    hours: '24',
    saveLeftEdge: false,
    extendedZoomOut: false,
  },
  canvas: {
    backgroundType: 'solid',
    background: '#000000',
    gradientTop: '#131313',
    gradientBottom: '#000000',
    vertGrid: true,
    vertGridColor: 'rgba(242, 242, 242, 0.2)',
    vertGridStyle: 1,
    horzGrid: true,
    horzGridColor: 'rgba(242, 242, 242, 0.2)',
    horzGridStyle: 1,
    crosshairColor: '#9C9C9C',
    crosshairStyle: 2,
    crosshairWidth: 1,
    watermarkMode: 'replay',
    watermarkColor: 'rgba(184, 184, 184, 0.25)',
    textColor: '#B8B8B8',
    fontSize: 12,
    scaleLineColor: 'rgba(242, 242, 242, 0)',
    navigation: 'hover',
    paneButtons: 'hover',
    marginTop: 10,
    marginBottom: 8,
    marginRight: 10,
  },
};

/** TradingView's date format choices (Scales and lines → Date format). */
export const DATE_FORMATS: Array<{ id: string; sample: string }> = [
  { id: "dd MMM 'yy", sample: "29 Sep '97" },
  { id: 'MMM dd, yyyy', sample: 'Sep 29, 1997' },
  { id: 'MMM yyyy', sample: 'Sep 1997' },
  { id: 'MMM dd', sample: 'Sep 29' },
  { id: 'dd MMM', sample: '29 Sep' },
  { id: 'yyyy-MM-dd', sample: '1997-09-29' },
  { id: 'yy-MM-dd', sample: '97-09-29' },
  { id: 'yy/MM/dd', sample: '97/09/29' },
  { id: 'yyyy/MM/dd', sample: '1997/09/29' },
  { id: 'dd-MM-yyyy', sample: '29-09-1997' },
  { id: 'dd-MM-yy', sample: '29-09-97' },
  { id: 'dd/MM/yy', sample: '29/09/97' },
  { id: 'dd/MM/yyyy', sample: '29/09/1997' },
  { id: 'MM/dd/yy', sample: '09/29/97' },
  { id: 'MM/dd/yyyy', sample: '09/29/1997' },
];

const KEY = 'openview_chart_settings_v1';
const TEMPLATES_KEY = 'openview_chart_templates_v1';
const DEFAULT_TEMPLATE_KEY = 'openview_chart_default_template_v1';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** `saved` laid over the defaults, group by group, keeping only known keys of the right type. */
function mergeSettings(saved: unknown, base: ChartSettings = DEFAULT_CHART_SETTINGS): ChartSettings {
  const out = clone(base);
  if (!saved || typeof saved !== 'object') return out;
  for (const group of Object.keys(out) as Array<keyof ChartSettings>) {
    const src = (saved as Record<string, unknown>)[group];
    if (!src || typeof src !== 'object') continue;
    const target = out[group] as unknown as Record<string, unknown>;
    for (const key of Object.keys(target)) {
      const value = (src as Record<string, unknown>)[key];
      if (value === undefined) continue;
      if (value === null ? target[key] === null || key === 'precision' : typeof value === typeof target[key] || key === 'precision') {
        target[key] = value;
      }
    }
  }
  return out;
}

interface ChartTemplate {
  name: string;
  settings: ChartSettings;
}

let current: ChartSettings = mergeSettings(readJson<unknown>(KEY, null), userDefault());
let committed = current;
const edits = new Set<(before: ChartSettings, after: ChartSettings) => void>();
const listeners = new Set<() => void>();

function userDefault(): ChartSettings {
  return mergeSettings(readJson<unknown>(DEFAULT_TEMPLATE_KEY, null));
}

export const chartSettings = {
  get(): ChartSettings {
    return current;
  },
  /** localStorage changed under the page (another browser of the account, another tab): read the settings again. */
  reload(): void {
    const next = mergeSettings(readJson<unknown>(KEY, null), userDefault());
    committed = next;
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    current = next;
    listeners.forEach((fn) => fn());
  },
  /** Replace the settings; `persist` false is a live preview while the dialog is open. */
  set(next: ChartSettings, persist = true): void {
    current = next;
    if (persist) {
      const before = committed;
      committed = next;
      writeJson(KEY, next);
      edits.forEach(fn => fn(before, next));
    }
    listeners.forEach((fn) => fn());
  },
  update(mutate: (draft: ChartSettings) => void, persist = true): void {
    const draft = clone(current);
    mutate(draft);
    this.set(draft, persist);
  },
  cancelPreview() {
    this.set(committed, false);
  },
  onEdit(fn: (before: ChartSettings, after: ChartSettings) => void) {
    edits.add(fn);
    return () => { edits.delete(fn); };
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  /** The user's saved default if there is one, otherwise TradingView's. */
  defaults(): ChartSettings {
    return userDefault();
  },
  factoryDefaults(): ChartSettings {
    return clone(DEFAULT_CHART_SETTINGS);
  },
  saveAsDefault(settings: ChartSettings): void {
    writeJson(DEFAULT_TEMPLATE_KEY, settings);
  },
  templates(): ChartTemplate[] {
    const raw = readJson<unknown>(TEMPLATES_KEY, null);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((t): t is ChartTemplate => !!t && typeof (t as ChartTemplate).name === 'string')
      .map((t) => ({ name: t.name, settings: mergeSettings(t.settings) }));
  },
  saveTemplate(name: string, settings: ChartSettings): void {
    const list = this.templates().filter((t) => t.name !== name);
    list.push({ name, settings: clone(settings) });
    writeJson(TEMPLATES_KEY, list);
  },
  deleteTemplate(name: string): void {
    writeJson(TEMPLATES_KEY, this.templates().filter((t) => t.name !== name));
  },
};

export function useChartSettings(): ChartSettings {
  return useSyncExternalStore(chartSettings.subscribe, chartSettings.get);
}
