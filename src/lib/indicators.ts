import type { IndicatorInstance, InputValue, PlotStyle } from '../types';
import type { KLineBar } from '../services/binance';
import { CVDCalculator } from '../services/cvd';
import { CipherBCalculator } from '../services/cipherB';
import { intervalDef, intervalMs } from './intervals';
import { alignCloses, recessionMarks, type RecessionPeriod } from '../shared/compare';
import { LIQ_DEFAULT_TIERS, LIQ_DEFAULTS, type LiqSettings } from '../shared/liqmap';
import { pinsFromFactors } from '../chart/paneModel';
import * as ta from './ta';

/**
 * Indicator catalogue: what the Indicators dialog lists and how each one is
 * calculated and drawn. Names, inputs, default colours and plot styles follow
 * TradingView's built-ins (Pine sources of the standard library indicators).
 */

type IndicatorCategory = 'technicals' | 'profiles' | 'custom';

export interface InputDef {
  id: string;
  name: string;
  /** 'symbol': another symbol's id (the Compare studies). */
  type: 'int' | 'float' | 'source' | 'select' | 'bool' | 'symbol';
  def: InputValue;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  /** Left out of the legend line. */
  quiet?: boolean;
}

type PlotKind = 'line' | 'stepline' | 'histogram' | 'columns' | 'circles' | 'cross' | 'area' | 'shape';

export interface PlotDef {
  id: string;
  title: string;
  kind: PlotKind;
  color: string;
  /** Colour set picked per bar by the calculation (titles for the Style tab). */
  palette?: Array<{ title: string; color: string }>;
  width?: number;
  lineStyle?: number;
  /** Listed in the Style tab but switched off until the user enables it. */
  off?: boolean;
  /** kind 'shape' (Pine plotshape): a non-NaN value marks the bar; the shape sits above its high or below its low. */
  shape?: 'triangleup' | 'triangledown';
  location?: 'abovebar' | 'belowbar';
  /** Pine size: tiny, small, normal, large, huge. */
  size?: 'tiny' | 'small' | 'normal' | 'large' | 'huge';
}

export interface LevelDef {
  id: string;
  title: string;
  value: number;
  color: string;
  /** 0 solid, 1 dotted, 2 dashed. */
  lineStyle: number;
}

export interface FillDef {
  id: string;
  title: string;
  /** Plot or level ids the background is drawn between. */
  a: string;
  b: string;
  color: string;
  /** Colour where `a` is below `b` (Ichimoku cloud). */
  color2?: string;
}

export interface Computed {
  plots: Record<string, number[]>;
  /** Per-bar index into the plot's palette. */
  palette?: Record<string, number[]>;
  /** Pivot-style level segments (drawn by a primitive). */
  segments?: ta.PivotPeriod[];
}

interface ComputeContext {
  interval: string;
  /** Bars of another symbol on the chart's interval, oldest first (Compare / Add symbol); undefined until they are loaded. */
  external?: (symbol: string) => KLineBar[] | undefined;
  /** US recessions as [first day, last day] in ms UTC (the last end is null while one runs); undefined until loaded. */
  recessions?: RecessionPeriod[];
}

export type { RecessionPeriod };

export interface IndicatorDef {
  type: string;
  /** Name in the Indicators dialog (TradingView's sentence case). */
  name: string;
  /** Legend title. */
  short: string;
  category: IndicatorCategory;
  engine: 'series' | 'canvas';
  pane: 'main' | 'sub';
  /** Main-pane indicators only: "volume" gets its own hidden scale at the bottom of the pane. */
  scale?: 'price' | 'volume';
  /** How values are printed: instrument price, compact volume, or fixed decimals. */
  format: 'price' | 'volume' | number;
  description: string;
  inputs: InputDef[];
  plots: PlotDef[];
  levels?: LevelDef[];
  fills?: FillDef[];
  /** Bars the plots reach past the last bar (Ichimoku displacement). */
  extend?: (inputs: Record<string, InputValue>) => number;
  compute?: (bars: KLineBar[], inputs: Record<string, InputValue>, ctx: ComputeContext) => Computed;
  /** Data the indicator cannot work without. */
  requires?: 'takerVolume' | 'binance';
  /**
   * One of the Compare / Add symbol studies (TradingView's Overlay study) and where the other symbol's line goes:
   * on the main symbol's scale, which turns to percent ("Same % scale"), on a price scale of its own in the main
   * pane ("New price scale"), or in a pane of its own ("New pane").
   */
  compare?: CompareMode;
  /** Not offered in the Indicators dialog. */
  hidden?: boolean;
  /** Marked "new"/"beta" style tag in the dialog. */
  tag?: string;
}

const LIQ_ENTRY_OPTIONS = ['Typical price (HLC/3)', 'Close'];
const LIQ_SPLIT_OPTIONS = ['50 / 50', 'Taker buy / sell volume'];
/** How the heatmap is drawn: the open levels as bands with a profile (default), or Coinglass's full field. */
const LIQ_STYLE_OPTIONS = ['Bands and profile', 'Heatmap (Coinglass)'];

const BLUE = '#2962FF';
const ORANGE = '#FF6D00';
const PURPLE = '#7E57C2';
const GREY = '#787B86';
const GREY_HALF = 'rgba(120, 123, 134, 0.5)';
const UP = '#089981';
const DOWN = '#F23645';
const BAND_BLUE = 'rgba(33, 150, 243, 0.05)';
const BAND_BLUE_STRONG = 'rgba(33, 150, 243, 0.1)';
const BAND_PURPLE = 'rgba(126, 87, 194, 0.1)';

const int = (id: string, name: string, def: number, extra: Partial<InputDef> = {}): InputDef => ({
  id, name, type: 'int', def, min: 1, max: 5000, step: 1, ...extra,
});
const float = (id: string, name: string, def: number, extra: Partial<InputDef> = {}): InputDef => ({
  id, name, type: 'float', def, min: 0.001, max: 5000, step: 0.1, ...extra,
});
const src = (def = 'close', id = 'source', name = 'Source'): InputDef => ({ id, name, type: 'source', def, options: [...ta.SOURCES] });
const select = (id: string, name: string, def: string, options: string[], extra: Partial<InputDef> = {}): InputDef => ({
  id, name, type: 'select', def, options, ...extra,
});
const bool = (id: string, name: string, def: boolean, extra: Partial<InputDef> = {}): InputDef => ({
  id, name, type: 'bool', def, quiet: true, ...extra,
});
const line = (id: string, title: string, color: string, extra: Partial<PlotDef> = {}): PlotDef => ({
  id, title, kind: 'line', color, width: 1, lineStyle: 0, ...extra,
});
const level = (id: string, title: string, value: number, color = GREY, lineStyle = 2): LevelDef => ({ id, title, value, color, lineStyle });

const num = (inputs: Record<string, InputValue>, id: string): number => Number(inputs[id]);
const str = (inputs: Record<string, InputValue>, id: string): string => String(inputs[id]);
const MA_TYPES = ['SMA', 'EMA', 'SMMA (RMA)', 'WMA', 'VWMA'];
const volumes = (bars: KLineBar[]): number[] => bars.map((b) => b.volume);

function maDef(type: string, name: string, short: string, maType: string, description: string): IndicatorDef {
  return {
    type, name, short, category: 'technicals', engine: 'series', pane: 'main', format: 'price', description,
    inputs: [int('length', 'Length', 9), src(), int('offset', 'Offset', 0, { min: -500, max: 500, quiet: true })],
    plots: [line('ma', 'MA', BLUE)],
    compute: (bars, inp) => ({
      plots: { ma: ta.shift(ta.ma(maType, ta.source(bars, str(inp, 'source')), num(inp, 'length'), volumes(bars)), num(inp, 'offset')) },
    }),
  };
}

/** The timeframe TradingView's "Auto" pivots use for a chart interval. */
function autoPivotPeriod(interval: string): 'session' | 'week' | 'month' | 'year' {
  const iv = intervalDef(interval);
  if (iv.ms <= 15 * 60_000) return 'session';
  if (iv.ms < 86_400_000) return 'week';
  if (iv.unit === 'd' && iv.span === 1) return 'month';
  return 'year';
}

export const INDICATORS: IndicatorDef[] = [
  {
    type: 'VOL', name: 'Volume', short: 'Vol', category: 'technicals', engine: 'series', pane: 'main', scale: 'volume', format: 'volume',
    description: 'Traded volume per bar, drawn at the bottom of the price pane.',
    inputs: [int('maLength', 'MA Length', 20, { quiet: true }), bool('prevClose', 'Color based on previous close', false)],
    plots: [
      {
        id: 'vol', title: 'Volume', kind: 'columns', color: 'rgba(38, 166, 154, 0.5)',
        palette: [
          { title: 'Growing', color: 'rgba(38, 166, 154, 0.5)' },
          { title: 'Falling', color: 'rgba(239, 83, 80, 0.5)' },
        ],
      },
      line('ma', 'Volume MA', BLUE, { off: true }),
    ],
    compute: (bars, inp) => {
      const prev = inp.prevClose === true;
      return {
        plots: { vol: volumes(bars), ma: ta.sma(volumes(bars), num(inp, 'maLength')) },
        palette: { vol: bars.map((b, i) => ((prev && i > 0 ? b.close >= bars[i - 1].close : b.close >= b.open) ? 0 : 1)) },
      };
    },
  },
  maDef('MA', 'Moving average simple', 'SMA', 'SMA', 'The average of the source over the last Length bars.'),
  maDef('EMA', 'Moving average exponential', 'EMA', 'EMA', 'An average that weights recent bars more.'),
  maDef('WMA', 'Moving average weighted', 'WMA', 'WMA', 'A linearly weighted average of the source.'),
  maDef('SMMA', 'Smoothed moving average', 'SMMA', 'SMMA (RMA)', 'Wilder-style smoothed average.'),
  {
    type: 'VWAP', name: 'Volume weighted average price', short: 'VWAP', category: 'technicals', engine: 'series', pane: 'main', format: 'price',
    description: 'Average price weighted by volume, restarted at every anchor period.',
    inputs: [
      select('anchor', 'Anchor Period', 'Session', ['Session', 'Week', 'Month', 'Quarter', 'Year']),
      src('hlc3'),
      select('bandsMode', 'Bands Calculation Mode', 'Standard Deviation', ['Standard Deviation'], { quiet: true }),
      float('mult1', 'Bands Multiplier #1', 1, { quiet: true }),
      float('mult2', 'Bands Multiplier #2', 2, { quiet: true }),
      float('mult3', 'Bands Multiplier #3', 3, { quiet: true }),
    ],
    plots: [
      line('vwap', 'VWAP', BLUE),
      line('u1', 'Upper Band #1', '#4CAF50'), line('l1', 'Lower Band #1', '#4CAF50'),
      line('u2', 'Upper Band #2', '#808000', { off: true }), line('l2', 'Lower Band #2', '#808000', { off: true }),
      line('u3', 'Upper Band #3', '#00897B', { off: true }), line('l3', 'Lower Band #3', '#00897B', { off: true }),
    ],
    fills: [{ id: 'f1', title: 'Bands Fill #1', a: 'u1', b: 'l1', color: 'rgba(76, 175, 80, 0.05)' }],
    compute: (bars, inp) => {
      const r = ta.vwap(
        bars, ta.source(bars, str(inp, 'source')),
        str(inp, 'anchor').toLowerCase() as 'session',
        [num(inp, 'mult1'), num(inp, 'mult2'), num(inp, 'mult3')]
      );
      return { plots: { vwap: r.vwap, u1: r.upper[0], l1: r.lower[0], u2: r.upper[1], l2: r.lower[1], u3: r.upper[2], l3: r.lower[2] } };
    },
  },
  {
    type: 'BB', name: 'Bollinger Bands', short: 'BB', category: 'technicals', engine: 'series', pane: 'main', format: 'price',
    description: 'A moving average with bands a number of standard deviations above and below.',
    inputs: [
      int('length', 'Length', 20), select('maType', 'Basis MA Type', 'SMA', MA_TYPES), src(),
      float('mult', 'StdDev', 2, { min: 0.001, max: 50 }), int('offset', 'Offset', 0, { min: -500, max: 500, quiet: true }),
    ],
    plots: [line('basis', 'Basis', BLUE), line('upper', 'Upper', DOWN), line('lower', 'Lower', UP)],
    fills: [{ id: 'bg', title: 'Background', a: 'upper', b: 'lower', color: BAND_BLUE }],
    compute: (bars, inp) => {
      const s = ta.source(bars, str(inp, 'source'));
      const len = num(inp, 'length');
      const basis = ta.ma(str(inp, 'maType'), s, len, volumes(bars));
      const dev = ta.stdev(s, len).map((v) => v * num(inp, 'mult'));
      const off = num(inp, 'offset');
      return {
        plots: {
          basis: ta.shift(basis, off),
          upper: ta.shift(basis.map((v, i) => v + dev[i]), off),
          lower: ta.shift(basis.map((v, i) => v - dev[i]), off),
        },
      };
    },
  },
  {
    type: 'KC', name: 'Keltner channels', short: 'KC', category: 'technicals', engine: 'series', pane: 'main', format: 'price',
    description: 'A moving average with bands a multiple of the average true range away.',
    inputs: [
      int('length', 'Length', 20), float('mult', 'Multiplier', 2), src(), bool('exp', 'Use Exponential MA', true),
      select('bands', 'Bands Style', 'Average True Range', ['Average True Range', 'True Range', 'Range'], { quiet: true }),
      int('atrLength', 'ATR Length', 10, { quiet: true }),
    ],
    plots: [line('upper', 'Upper', BLUE), line('basis', 'Basis', BLUE), line('lower', 'Lower', BLUE)],
    fills: [{ id: 'bg', title: 'Background', a: 'upper', b: 'lower', color: BAND_BLUE }],
    compute: (bars, inp) => {
      const len = num(inp, 'length');
      const s = ta.source(bars, str(inp, 'source'));
      const basis = inp.exp === false ? ta.sma(s, len) : ta.ema(s, len);
      const style = str(inp, 'bands');
      const range =
        style === 'True Range' ? ta.trueRange(bars)
        : style === 'Range' ? ta.rma(bars.map((b) => b.high - b.low), len)
        : ta.atr(bars, num(inp, 'atrLength'));
      const m = num(inp, 'mult');
      return { plots: { basis, upper: basis.map((v, i) => v + range[i] * m), lower: basis.map((v, i) => v - range[i] * m) } };
    },
  },
  {
    type: 'DC', name: 'Donchian channels', short: 'DC', category: 'technicals', engine: 'series', pane: 'main', format: 'price',
    description: 'The highest high and lowest low of the last Length bars, with their midpoint.',
    inputs: [int('length', 'Length', 20), int('offset', 'Offset', 0, { min: -500, max: 500, quiet: true })],
    plots: [line('basis', 'Basis', ORANGE), line('upper', 'Upper', BLUE), line('lower', 'Lower', BLUE)],
    fills: [{ id: 'bg', title: 'Background', a: 'upper', b: 'lower', color: BAND_BLUE }],
    compute: (bars, inp) => {
      const len = num(inp, 'length');
      const off = num(inp, 'offset');
      const upper = ta.highest(bars.map((b) => b.high), len);
      const lower = ta.lowest(bars.map((b) => b.low), len);
      return { plots: { upper: ta.shift(upper, off), lower: ta.shift(lower, off), basis: ta.shift(upper.map((v, i) => (v + lower[i]) / 2), off) } };
    },
  },
  {
    type: 'ICHIMOKU', name: 'Ichimoku cloud', short: 'Ichimoku', category: 'technicals', engine: 'series', pane: 'main', format: 'price',
    description: 'Conversion and base lines, the lagging span and the leading cloud.',
    inputs: [
      int('conversion', 'Conversion Line Length', 9), int('base', 'Base Line Length', 26),
      int('spanB', 'Leading Span B Length', 52), int('displacement', 'Lagging Span', 26),
    ],
    plots: [
      line('conversion', 'Conversion Line', BLUE), line('base', 'Base Line', '#B71C1C'), line('lagging', 'Lagging Span', '#43A047'),
      line('leadA', 'Leading Span A', '#A5D6A7'), line('leadB', 'Leading Span B', '#EF9A9A'),
    ],
    fills: [{ id: 'cloud', title: 'Plots Background', a: 'leadA', b: 'leadB', color: 'rgba(67, 160, 71, 0.1)', color2: 'rgba(244, 67, 54, 0.1)' }],
    extend: (inp) => Math.max(0, num(inp, 'displacement') - 1),
    compute: (bars, inp) => {
      const high = bars.map((b) => b.high);
      const low = bars.map((b) => b.low);
      const mid = (len: number) => {
        const h = ta.highest(high, len);
        const l = ta.lowest(low, len);
        return h.map((v, i) => (v + l[i]) / 2);
      };
      const conversion = mid(num(inp, 'conversion'));
      const base = mid(num(inp, 'base'));
      const d = Math.max(0, num(inp, 'displacement') - 1);
      const total = bars.length + d;
      return {
        plots: {
          conversion, base,
          lagging: ta.shift(bars.map((b) => b.close), -d),
          leadA: ta.shift(conversion.map((v, i) => (v + base[i]) / 2), d, total),
          leadB: ta.shift(mid(num(inp, 'spanB')), d, total),
        },
      };
    },
  },
  {
    type: 'SUPERTREND', name: 'Supertrend', short: 'Supertrend', category: 'technicals', engine: 'series', pane: 'main', format: 'price',
    description: 'A trailing stop line built from the average true range; it flips side when price closes through it.',
    inputs: [int('atrLength', 'ATR Length', 10), float('factor', 'Factor', 3, { min: 0.01, max: 100 })],
    plots: [line('up', 'Up Trend', '#4CAF50'), line('down', 'Down Trend', DOWN), line('mid', 'Body Middle', 'rgba(0, 0, 0, 0)', { off: true })],
    fills: [
      { id: 'upFill', title: 'Uptrend background', a: 'mid', b: 'up', color: 'rgba(76, 175, 80, 0.1)' },
      { id: 'downFill', title: 'Downtrend background', a: 'mid', b: 'down', color: 'rgba(242, 54, 69, 0.1)' },
    ],
    compute: (bars, inp) => {
      const r = ta.supertrend(bars, num(inp, 'atrLength'), num(inp, 'factor'));
      return { plots: { up: r.up, down: r.down, mid: ta.source(bars, 'ohlc4') } };
    },
  },
  {
    type: 'SAR', name: 'Parabolic SAR', short: 'SAR', category: 'technicals', engine: 'series', pane: 'main', format: 'price',
    description: 'Stop-and-reverse dots that trail the trend.',
    inputs: [
      float('start', 'Start', 0.02, { step: 0.01, min: 0.001, max: 1 }), float('increment', 'Increment', 0.02, { step: 0.01, min: 0.001, max: 1 }),
      float('max', 'Max Value', 0.2, { step: 0.01, min: 0.001, max: 5 }),
    ],
    plots: [{ id: 'sar', title: 'ParabolicSAR', kind: 'cross', color: BLUE, width: 1 }],
    compute: (bars, inp) => ({ plots: { sar: ta.parabolicSar(bars, num(inp, 'start'), num(inp, 'increment'), num(inp, 'max')) } }),
  },
  {
    type: 'PIVOTS', name: 'Pivot points standard', short: 'Pivots', category: 'technicals', engine: 'series', pane: 'main', format: 'price',
    description: 'Support and resistance levels from the previous period\'s high, low and close.',
    inputs: [
      select('kind', 'Type', 'Traditional', ['Traditional', 'Fibonacci', 'Woodie', 'Classic', 'DM', 'Camarilla']),
      select('timeframe', 'Pivots Timeframe', 'Auto', ['Auto', 'Daily', 'Weekly', 'Monthly', 'Quarterly', 'Yearly']),
      int('count', 'Number of Pivots Back', 15, { max: 200 }),
      bool('labels', 'Show Labels', true), bool('prices', 'Show Prices', true),
    ],
    plots: [line('levels', 'Levels', ORANGE)],
    compute: (bars, inp, ctx) => {
      const tf = str(inp, 'timeframe');
      const period =
        tf === 'Daily' ? 'session' : tf === 'Weekly' ? 'week' : tf === 'Monthly' ? 'month' : tf === 'Quarterly' ? 'quarter'
        : tf === 'Yearly' ? 'year' : autoPivotPeriod(ctx.interval);
      return { plots: {}, segments: ta.pivotPoints(bars, period, str(inp, 'kind'), num(inp, 'count')) };
    },
  },
  // --- oscillators -----------------------------------------------------------
  {
    type: 'RSI', name: 'Relative strength index', short: 'RSI', category: 'technicals', engine: 'series', pane: 'sub', format: 2,
    description: 'Momentum from 0 to 100; above 70 is overbought, below 30 oversold.',
    inputs: [int('length', 'RSI Length', 14), src()],
    plots: [line('rsi', 'RSI', PURPLE)],
    levels: [level('upper', 'RSI Upper Band', 70), level('middle', 'RSI Middle Band', 50, GREY_HALF), level('lower', 'RSI Lower Band', 30)],
    fills: [{ id: 'bg', title: 'RSI Background Fill', a: 'upper', b: 'lower', color: BAND_PURPLE }],
    compute: (bars, inp) => ({ plots: { rsi: ta.rsi(ta.source(bars, str(inp, 'source')), num(inp, 'length')) } }),
  },
  {
    type: 'MACD', name: 'Moving average convergence divergence', short: 'MACD', category: 'technicals', engine: 'series', pane: 'sub', format: 'price',
    description: 'The difference of two moving averages, its signal line and their histogram.',
    inputs: [
      int('fast', 'Fast Length', 12), int('slow', 'Slow Length', 26), src(), int('signal', 'Signal Smoothing', 9),
      select('oscType', 'Oscillator MA Type', 'EMA', ['SMA', 'EMA'], { quiet: true }),
      select('sigType', 'Signal Line MA Type', 'EMA', ['SMA', 'EMA'], { quiet: true }),
    ],
    plots: [
      {
        id: 'hist', title: 'Histogram', kind: 'columns', color: '#26A69A',
        palette: [
          { title: 'Above grow', color: '#26A69A' }, { title: 'Above fall', color: '#B2DFDB' },
          { title: 'Below grow', color: '#FFCDD2' }, { title: 'Below fall', color: '#FF5252' },
        ],
      },
      line('macd', 'MACD', BLUE), line('signal', 'Signal', ORANGE),
    ],
    levels: [level('zero', 'Zero Line', 0, GREY_HALF, 0)],
    compute: (bars, inp) => {
      const s = ta.source(bars, str(inp, 'source'));
      const f = ta.ma(str(inp, 'oscType'), s, num(inp, 'fast'));
      const sl = ta.ma(str(inp, 'oscType'), s, num(inp, 'slow'));
      const macd = f.map((v, i) => v - sl[i]);
      const signal = ta.ma(str(inp, 'sigType'), macd, num(inp, 'signal'));
      const hist = macd.map((v, i) => v - signal[i]);
      return {
        plots: { hist, macd, signal },
        palette: { hist: hist.map((v, i) => (v >= 0 ? (i > 0 && hist[i - 1] < v ? 0 : 1) : i > 0 && hist[i - 1] < v ? 2 : 3)) },
      };
    },
  },
  {
    type: 'STOCH', name: 'Stochastic', short: 'Stoch', category: 'technicals', engine: 'series', pane: 'sub', format: 2,
    description: 'Where the close sits in the recent high-low range, smoothed.',
    inputs: [int('length', '%K Length', 14), int('smoothK', '%K Smoothing', 1), int('smoothD', '%D Smoothing', 3)],
    plots: [line('k', '%K', BLUE), line('d', '%D', ORANGE)],
    levels: [level('upper', 'Upper Band', 80), level('middle', 'Middle Band', 50, GREY_HALF), level('lower', 'Lower Band', 20)],
    fills: [{ id: 'bg', title: 'Background', a: 'upper', b: 'lower', color: BAND_BLUE_STRONG }],
    compute: (bars, inp) => {
      const k = ta.sma(ta.stoch(bars.map((b) => b.close), bars.map((b) => b.high), bars.map((b) => b.low), num(inp, 'length')), num(inp, 'smoothK'));
      return { plots: { k, d: ta.sma(k, num(inp, 'smoothD')) } };
    },
  },
  {
    type: 'STOCHRSI', name: 'Stochastic RSI', short: 'Stoch RSI', category: 'technicals', engine: 'series', pane: 'sub', format: 2,
    description: 'The stochastic oscillator applied to RSI values.',
    inputs: [int('smoothK', 'K', 3), int('smoothD', 'D', 3), int('rsiLength', 'RSI Length', 14), int('stochLength', 'Stochastic Length', 14), src('close', 'source', 'RSI Source')],
    plots: [line('k', 'K', BLUE), line('d', 'D', ORANGE)],
    levels: [level('upper', 'Upper Band', 80), level('middle', 'Middle Band', 50, GREY_HALF), level('lower', 'Lower Band', 20)],
    fills: [{ id: 'bg', title: 'Background', a: 'upper', b: 'lower', color: BAND_BLUE_STRONG }],
    compute: (bars, inp) => {
      const r = ta.rsi(ta.source(bars, str(inp, 'source')), num(inp, 'rsiLength'));
      const k = ta.sma(ta.stoch(r, r, r, num(inp, 'stochLength')), num(inp, 'smoothK'));
      return { plots: { k, d: ta.sma(k, num(inp, 'smoothD')) } };
    },
  },
  {
    type: 'CCI', name: 'Commodity channel index', short: 'CCI', category: 'technicals', engine: 'series', pane: 'sub', format: 2,
    description: 'The distance of price from its average, in mean deviations.',
    inputs: [int('length', 'Length', 20), src('hlc3')],
    plots: [line('cci', 'CCI', BLUE)],
    levels: [level('upper', 'Upper Band', 100), level('middle', 'Middle Band', 0, GREY_HALF), level('lower', 'Lower Band', -100)],
    fills: [{ id: 'bg', title: 'Background', a: 'upper', b: 'lower', color: BAND_BLUE_STRONG }],
    compute: (bars, inp) => {
      const s = ta.source(bars, str(inp, 'source'));
      const len = num(inp, 'length');
      const mean = ta.sma(s, len);
      const dev = ta.meanDeviation(s, len);
      return { plots: { cci: s.map((v, i) => (dev[i] ? (v - mean[i]) / (0.015 * dev[i]) : NaN)) } };
    },
  },
  {
    type: 'WR', name: 'Williams percent range', short: '%R', category: 'technicals', engine: 'series', pane: 'sub', format: 2,
    description: 'Where the close sits in the recent high-low range, from 0 to -100.',
    inputs: [int('length', 'Length', 14), src()],
    plots: [line('r', '%R', PURPLE)],
    levels: [level('upper', 'Upper Band', -20), level('middle', 'Middle Level', -50, GREY_HALF, 1), level('lower', 'Lower Band', -80)],
    fills: [{ id: 'bg', title: 'Background', a: 'upper', b: 'lower', color: BAND_PURPLE }],
    compute: (bars, inp) => {
      const len = num(inp, 'length');
      const hh = ta.highest(bars.map((b) => b.high), len);
      const ll = ta.lowest(bars.map((b) => b.low), len);
      const s = ta.source(bars, str(inp, 'source'));
      return { plots: { r: s.map((v, i) => (hh[i] - ll[i] ? (100 * (v - hh[i])) / (hh[i] - ll[i]) : NaN)) } };
    },
  },
  {
    type: 'MFI', name: 'Money flow index', short: 'MFI', category: 'technicals', engine: 'series', pane: 'sub', format: 2,
    description: 'An RSI that weights each bar by its volume.',
    inputs: [int('length', 'Length', 14)],
    plots: [line('mfi', 'MF', PURPLE)],
    levels: [level('upper', 'Overbought', 80), level('middle', 'Middle Band', 50, GREY_HALF), level('lower', 'Oversold', 20)],
    fills: [{ id: 'bg', title: 'Background', a: 'upper', b: 'lower', color: BAND_PURPLE }],
    compute: (bars, inp) => {
      const len = num(inp, 'length');
      const tp = ta.source(bars, 'hlc3');
      const ch = ta.change(tp);
      const pos = ta.sma(ch.map((c, i) => (Number.isNaN(c) ? NaN : c > 0 ? tp[i] * bars[i].volume : 0)), len);
      const neg = ta.sma(ch.map((c, i) => (Number.isNaN(c) ? NaN : c < 0 ? tp[i] * bars[i].volume : 0)), len);
      return { plots: { mfi: pos.map((p, i) => (Number.isNaN(p) ? NaN : neg[i] === 0 ? 100 : 100 - 100 / (1 + p / neg[i]))) } };
    },
  },
  {
    type: 'ATR', name: 'Average true range', short: 'ATR', category: 'technicals', engine: 'series', pane: 'sub', format: 'price',
    description: 'The average bar range including gaps: volatility in price units.',
    inputs: [int('length', 'Length', 14), select('smoothing', 'Smoothing', 'RMA', ['RMA', 'SMA', 'EMA', 'WMA'])],
    plots: [line('atr', 'ATR', '#B71C1C')],
    compute: (bars, inp) => ({ plots: { atr: ta.atr(bars, num(inp, 'length'), str(inp, 'smoothing')) } }),
  },
  {
    type: 'ADX', name: 'Average directional index', short: 'ADX', category: 'technicals', engine: 'series', pane: 'sub', format: 2,
    description: 'Trend strength from 0 to 100, whatever the direction.',
    inputs: [int('adxLength', 'ADX Smoothing', 14), int('diLength', 'DI Length', 14)],
    plots: [line('adx', 'ADX', DOWN)],
    compute: (bars, inp) => ({ plots: { adx: ta.dmi(bars, num(inp, 'diLength'), num(inp, 'adxLength')).adx } }),
  },
  {
    type: 'DMI', name: 'Directional movement index', short: 'DMI', category: 'technicals', engine: 'series', pane: 'sub', format: 2,
    description: '+DI and -DI with the ADX trend-strength line.',
    inputs: [int('adxLength', 'ADX Smoothing', 14), int('diLength', 'DI Length', 14)],
    plots: [line('adx', 'ADX', '#F50057'), line('plus', '+DI', BLUE), line('minus', '-DI', ORANGE)],
    compute: (bars, inp) => {
      const r = ta.dmi(bars, num(inp, 'diLength'), num(inp, 'adxLength'));
      return { plots: { adx: r.adx, plus: r.plus, minus: r.minus } };
    },
  },
  {
    type: 'OBV', name: 'On balance volume', short: 'OBV', category: 'technicals', engine: 'series', pane: 'sub', format: 'volume',
    description: 'A running total of volume: added on up closes, subtracted on down closes.',
    inputs: [],
    plots: [line('obv', 'OnBalanceVolume', BLUE)],
    compute: (bars) => ({
      plots: { obv: ta.cumulative(bars.map((b, i) => (i === 0 ? 0 : Math.sign(b.close - bars[i - 1].close) * b.volume))) },
    }),
  },
  {
    type: 'PVT', name: 'Price volume trend', short: 'PVT', category: 'technicals', engine: 'series', pane: 'sub', format: 'volume',
    description: 'A running total of volume weighted by the percent price change.',
    inputs: [],
    plots: [line('pvt', 'PVT', BLUE)],
    compute: (bars) => ({
      plots: { pvt: ta.cumulative(bars.map((b, i) => (i === 0 || !bars[i - 1].close ? 0 : ((b.close - bars[i - 1].close) / bars[i - 1].close) * b.volume))) },
    }),
  },
  {
    type: 'ROC', name: 'Rate of change', short: 'ROC', category: 'technicals', engine: 'series', pane: 'sub', format: 2,
    description: 'Percent change of the source over Length bars.',
    inputs: [int('length', 'Length', 9), src()],
    plots: [line('roc', 'ROC', BLUE)],
    levels: [level('zero', 'Zero Line', 0, GREY)],
    compute: (bars, inp) => {
      const s = ta.source(bars, str(inp, 'source'));
      const len = num(inp, 'length');
      return { plots: { roc: s.map((v, i) => (i >= len && s[i - len] ? (100 * (v - s[i - len])) / s[i - len] : NaN)) } };
    },
  },
  {
    type: 'MOM', name: 'Momentum', short: 'Mom', category: 'technicals', engine: 'series', pane: 'sub', format: 'price',
    description: 'The source minus the source Length bars ago.',
    inputs: [int('length', 'Length', 10), src()],
    plots: [line('mom', 'Mom', BLUE)],
    compute: (bars, inp) => ({ plots: { mom: ta.change(ta.source(bars, str(inp, 'source')), num(inp, 'length')) } }),
  },
  {
    type: 'AO', name: 'Awesome oscillator', short: 'AO', category: 'technicals', engine: 'series', pane: 'sub', format: 'price',
    description: 'A 5-bar minus a 34-bar average of the bar midpoint.',
    inputs: [],
    plots: [
      {
        id: 'ao', title: 'AO', kind: 'columns', color: UP,
        palette: [{ title: 'Growing', color: UP }, { title: 'Falling', color: DOWN }],
      },
    ],
    compute: (bars) => {
      const hl2 = ta.source(bars, 'hl2');
      const fast = ta.sma(hl2, 5);
      const slow = ta.sma(hl2, 34);
      const ao = fast.map((v, i) => v - slow[i]);
      return { plots: { ao }, palette: { ao: ao.map((v, i) => (i > 0 && v < ao[i - 1] ? 1 : 0)) } };
    },
  },
  {
    type: 'TRIX', name: 'TRIX', short: 'TRIX', category: 'technicals', engine: 'series', pane: 'sub', format: 2,
    description: 'The rate of change of a triple-smoothed EMA of the log close.',
    inputs: [int('length', 'Length', 18)],
    plots: [line('trix', 'TRIX', DOWN)],
    levels: [level('zero', 'Zero', 0, GREY)],
    compute: (bars, inp) => {
      const len = num(inp, 'length');
      const e = ta.ema(ta.ema(ta.ema(bars.map((b) => Math.log(b.close)), len), len), len);
      return { plots: { trix: ta.change(e).map((v) => v * 10000) } };
    },
  },
  // --- profiles ---------------------------------------------------------------
  {
    type: 'VP', name: 'Visible range volume profile', short: 'VRVP', category: 'profiles', engine: 'canvas', pane: 'main', format: 'volume',
    description: 'Volume by price for the bars on screen, with the point of control and the value area.',
    inputs: [], plots: [],
  },
  {
    type: 'DAILY_SVP', name: 'Session volume profile', short: 'SVP', category: 'profiles', engine: 'canvas', pane: 'main', format: 'volume',
    description: 'One volume profile per UTC day with POC, VAH and VAL.',
    inputs: [], plots: [],
  },
  // --- OpenView custom ---------------------------------------------------------
  {
    type: 'CVD', name: 'Cumulative volume delta', short: 'CVD', category: 'custom', engine: 'series', pane: 'sub', format: 'volume',
    description: 'Taker buy volume minus taker sell volume, per bar and cumulative. Binance only.',
    requires: 'takerVolume',
    inputs: [],
    plots: [
      {
        id: 'delta', title: 'Delta', kind: 'columns', color: 'rgba(8, 153, 129, 0.6)',
        palette: [{ title: 'Buying', color: 'rgba(8, 153, 129, 0.6)' }, { title: 'Selling', color: 'rgba(242, 54, 69, 0.6)' }],
      },
      line('cvd', 'CVD', '#FF9800'),
    ],
    compute: (bars) => {
      const r = CVDCalculator.calculate(bars as never) as Array<{ delta?: number; cvd?: number }>;
      const delta = r.map((v) => v.delta ?? NaN);
      return { plots: { delta, cvd: r.map((v) => v.cvd ?? NaN) }, palette: { delta: delta.map((v) => (v >= 0 ? 0 : 1)) } };
    },
  },
  {
    type: 'CIPHER_B', name: 'WaveTrend and money flow (Cipher B style)', short: 'Cipher B', category: 'custom', engine: 'series', pane: 'sub', format: 2,
    description: 'WaveTrend oscillator with money flow and buy / sell dots.',
    inputs: [],
    plots: [
      {
        id: 'mfi', title: 'Money flow', kind: 'columns', color: 'rgba(8, 153, 129, 0.4)',
        palette: [{ title: 'Positive', color: 'rgba(8, 153, 129, 0.4)' }, { title: 'Negative', color: 'rgba(242, 54, 69, 0.4)' }],
      },
      line('wt1', 'WT1', '#42A5F5'), line('wt2', 'WT2', '#EF5350'),
      { id: 'buy', title: 'Buy', kind: 'circles', color: UP, width: 3 },
      { id: 'sell', title: 'Sell', kind: 'circles', color: DOWN, width: 3 },
      { id: 'gold', title: 'Gold', kind: 'circles', color: '#FFB300', width: 4 },
    ],
    compute: (bars) => {
      const r = CipherBCalculator.calculate(bars as never) as unknown as Array<Record<string, number | undefined>>;
      const pick = (key: string) => r.map((v) => (typeof v[key] === 'number' ? (v[key] as number) : NaN));
      const mfi = pick('mfi');
      return {
        plots: { mfi, wt1: pick('wt1'), wt2: pick('wt2'), buy: pick('buyDot'), sell: pick('sellDot'), gold: pick('goldDot') },
        palette: { mfi: mfi.map((v) => (v >= 0 ? 0 : 1)) },
      };
    },
  },
  {
    // TradingView's built-in, ported from its Pine source (STD;Whilliams_Fractals, ref openview-tvcode/kit/studies/impl).
    type: 'FRACTALS', name: 'Williams fractal', short: 'Fractal', category: 'technicals', engine: 'series', pane: 'main', format: 0,
    description: 'Marks swing highs and lows: a high above the n bars on each side (equal highs allowed on the left), and the reverse for lows.',
    inputs: [int('n', 'Periods', 2, { min: 2 })],
    plots: [
      { id: 'down', title: 'Down fractals', kind: 'shape', color: '#F44336', shape: 'triangledown', location: 'belowbar', size: 'small' },
      { id: 'up', title: 'Up fractals', kind: 'shape', color: '#009688', shape: 'triangleup', location: 'abovebar', size: 'small' },
    ],
    compute: (bars, inp) => {
      const n = Math.max(2, Math.round(num(inp, 'n')));
      const len = bars.length;
      const up: number[] = new Array(len).fill(NaN);
      const down: number[] = new Array(len).fill(NaN);
      // Pine evaluates on bar i with x[k] = x[i - k]; the shape is drawn with offset -n, i.e. on bar i - n.
      for (let i = 0; i < len; i++) {
        if (i < n) continue;
        const H = (k: number) => (i - k >= 0 ? bars[i - k].high : NaN);
        const L = (k: number) => (i - k >= 0 ? bars[i - k].low : NaN);
        const h = H(n);
        const l = L(n);
        let upDown = true;
        const upUp = [true, true, true, true, true];
        let dnDown = true;
        const dnUp = [true, true, true, true, true];
        for (let k = 1; k <= n; k++) {
          upDown = upDown && H(n - k) < h;
          upUp[0] = upUp[0] && H(n + k) < h;
          upUp[1] = upUp[1] && H(n + 1) <= h && H(n + k + 1) < h;
          upUp[2] = upUp[2] && H(n + 1) <= h && H(n + 2) <= h && H(n + k + 2) < h;
          upUp[3] = upUp[3] && H(n + 1) <= h && H(n + 2) <= h && H(n + 3) <= h && H(n + k + 3) < h;
          upUp[4] = upUp[4] && H(n + 1) <= h && H(n + 2) <= h && H(n + 3) <= h && H(n + 4) <= h && H(n + k + 4) < h;
          dnDown = dnDown && L(n - k) > l;
          dnUp[0] = dnUp[0] && L(n + k) > l;
          dnUp[1] = dnUp[1] && L(n + 1) >= l && L(n + k + 1) > l;
          dnUp[2] = dnUp[2] && L(n + 1) >= l && L(n + 2) >= l && L(n + k + 2) > l;
          dnUp[3] = dnUp[3] && L(n + 1) >= l && L(n + 2) >= l && L(n + 3) >= l && L(n + k + 3) > l;
          dnUp[4] = dnUp[4] && L(n + 1) >= l && L(n + 2) >= l && L(n + 3) >= l && L(n + 4) >= l && L(n + k + 4) > l;
        }
        if (upDown && upUp.some(Boolean)) up[i - n] = bars[i - n].high;
        if (dnDown && dnUp.some(Boolean)) down[i - n] = bars[i - n].low;
      }
      return { plots: { up, down } };
    },
  },
  {
    // CT's "doritos": glaz's Leledc Exhaustion Bar (PUB;XJSjPPZEVk5n8t1DP1UCGvUnSfvLJ7dm), as triangles like the popular
    // "V4 PLUS" port. Source: openview-tvcode/community/leledc-exhaustion-bar-glaz-v2.pine.
    type: 'LELEDC', name: 'Leledc exhaustion', short: 'Leledc', category: 'custom', engine: 'series', pane: 'main', format: 0,
    description: 'Exhaustion bars: after more than N closes above (below) the close 4 bars back, a down (up) bar at the highest high (lowest low) of the last bars.',
    inputs: [
      int('majQual', 'Major bar count', 6), int('majLen', 'Major length', 30),
      int('minQual', 'Minor bar count', 5), int('minLen', 'Minor length', 5),
      bool('showMinor', 'Show minor', false),
    ],
    plots: [
      { id: 'majDown', title: 'Major bearish', kind: 'shape', color: '#F23645', shape: 'triangledown', location: 'abovebar', size: 'small' },
      { id: 'majUp', title: 'Major bullish', kind: 'shape', color: '#089981', shape: 'triangleup', location: 'belowbar', size: 'small' },
      { id: 'minDown', title: 'Minor bearish', kind: 'shape', color: '#F23645', shape: 'triangledown', location: 'abovebar', size: 'tiny' },
      { id: 'minUp', title: 'Minor bullish', kind: 'shape', color: '#089981', shape: 'triangleup', location: 'belowbar', size: 'tiny' },
    ],
    compute: (bars, inp) => {
      const high = bars.map((b) => b.high);
      const low = bars.map((b) => b.low);
      // Pine `lele(qual, len)`: bindex / sindex count closes above / below close[4] since the last signal (not in a row).
      const lele = (qual: number, len: number): number[] => {
        const hh = ta.highest(high, len);
        const ll = ta.lowest(low, len);
        const out: number[] = new Array(bars.length).fill(0);
        let bindex = 0;
        let sindex = 0;
        for (let i = 0; i < bars.length; i++) {
          const b = bars[i];
          if (i >= 4 && b.close > bars[i - 4].close) bindex++;
          if (i >= 4 && b.close < bars[i - 4].close) sindex++;
          if (bindex > qual && b.close < b.open && Number.isFinite(hh[i]) && b.high >= hh[i]) {
            bindex = 0;
            out[i] = -1;
          }
          if (sindex > qual && b.close > b.open && Number.isFinite(ll[i]) && b.low <= ll[i]) {
            sindex = 0;
            out[i] = 1;
          }
        }
        return out;
      };
      const major = lele(num(inp, 'majQual'), num(inp, 'majLen'));
      const showMinor = inp.showMinor === true;
      const minor = showMinor ? lele(num(inp, 'minQual'), num(inp, 'minLen')) : major.map(() => 0);
      const pick = (s: number[], v: number, src: number[]) => s.map((x, i) => (x === v ? src[i] : NaN));
      return {
        plots: {
          majDown: pick(major, -1, high), majUp: pick(major, 1, low),
          minDown: pick(minor, -1, high), minUp: pick(minor, 1, low),
        },
      };
    },
  },
  {
    // "the number of days without an X% drop", drop size and window configurable.
    type: 'DAYS_NO_DROP', name: 'Days without a drop', short: 'Days w/o drop', category: 'custom', engine: 'series', pane: 'sub', format: 0,
    description: 'Calendar days since price last fell the chosen % from its high (since the last drop, or within the last N days). Streaks at or above the highlight length are coloured.',
    inputs: [
      float('drop', 'Drop %', 10, { min: 0.1, max: 99, step: 0.5 }),
      int('window', 'Within days (0 = from the high since the last drop)', 0, { min: 0, max: 3650 }),
      int('highlight', 'Highlight streaks of at least (days)', 30, { min: 1, max: 10000 }),
      select('basis', 'Measure', 'High to low', ['High to low', 'Close to close']),
    ],
    plots: [
      {
        id: 'days', title: 'Days', kind: 'columns', color: 'rgba(41, 98, 255, 0.55)',
        palette: [{ title: 'Streak', color: 'rgba(41, 98, 255, 0.55)' }, { title: 'Long streak', color: 'rgba(8, 153, 129, 0.8)' }, { title: 'Drop', color: 'rgba(242, 54, 69, 0.9)' }],
      },
      line('record', 'Longest streak', '#FF9800', { lineStyle: 2 }),
    ],
    compute: (bars, inp) => {
      const n = bars.length;
      const DAY_MS = 86_400_000;
      const dropFrac = num(inp, 'drop') / 100;
      const windowMs = Math.max(0, num(inp, 'window')) * DAY_MS;
      const highlight = num(inp, 'highlight');
      const closeBasis = str(inp, 'basis') === 'Close to close';
      const hi = (i: number) => (closeBasis ? bars[i].close : bars[i].high);
      const lo = (i: number) => (closeBasis ? bars[i].close : bars[i].low);
      const days: number[] = new Array(n).fill(NaN);
      const record: number[] = new Array(n).fill(NaN);
      const palette: number[] = new Array(n).fill(0);
      let lastDropAt = n > 0 ? bars[0].timestamp : 0;
      let peak = -Infinity; // highest high since the last drop, previous bars only
      let best = 0;
      const dq: number[] = []; // window mode: indices of earlier bars with decreasing highs
      for (let i = 0; i < n; i++) {
        const t = bars[i].timestamp;
        let ref: number;
        if (windowMs > 0) {
          while (dq.length && bars[dq[0]].timestamp < t - windowMs) dq.shift();
          ref = dq.length ? hi(dq[0]) : -Infinity;
        } else {
          ref = peak;
        }
        const dropped = Number.isFinite(ref) && ref > 0 && (ref - lo(i)) / ref >= dropFrac;
        if (dropped) {
          lastDropAt = t;
          peak = -Infinity;
          dq.length = 0;
          days[i] = 0;
          palette[i] = 2;
        } else {
          const d = Math.floor((t - lastDropAt) / DAY_MS);
          days[i] = d;
          palette[i] = d >= highlight ? 1 : 0;
        }
        // This bar's high counts for the bars after it.
        peak = Math.max(peak, hi(i));
        while (dq.length && hi(dq[dq.length - 1]) <= hi(i)) dq.pop();
        dq.push(i);
        best = Math.max(best, days[i]);
        record[i] = best;
      }
      return { plots: { days, record }, palette: { days: palette } };
    },
  },
  {
    type: 'SQZMOM', name: 'Squeeze momentum (LazyBear)', short: 'SQZMOM_LB', category: 'custom', engine: 'series', pane: 'sub', format: 'price',
    description: "LazyBear's squeeze momentum: Bollinger Bands inside the Keltner Channel mark a squeeze, the histogram is the linear-regression momentum.",
    inputs: [
      int('bbLength', 'BB Length', 20), float('bbMult', 'BB MultFactor', 2),
      int('kcLength', 'KC Length', 20), float('kcMult', 'KC MultFactor', 1.5),
      bool('useTrueRange', 'Use TrueRange (KC)', true),
    ],
    plots: [
      {
        id: 'val', title: 'Momentum', kind: 'histogram', color: '#00FF00', width: 4,
        palette: [
          { title: 'Above rising', color: '#00FF00' }, { title: 'Above falling', color: '#008000' },
          { title: 'Below falling', color: '#FF0000' }, { title: 'Below rising', color: '#800000' },
        ],
      },
      { id: 'sqzOn', title: 'Squeeze on', kind: 'cross', color: '#D1D4DC', width: 2 },
      { id: 'sqzOff', title: 'Squeeze off', kind: 'cross', color: '#808080', width: 2 },
      { id: 'noSqz', title: 'No squeeze', kind: 'cross', color: '#2962FF', width: 2 },
    ],
    compute: (bars, inp) => {
      const close = bars.map((b) => b.close);
      const high = bars.map((b) => b.high);
      const low = bars.map((b) => b.low);
      const bbLen = num(inp, 'bbLength');
      const kcLen = num(inp, 'kcLength');
      const kcMult = num(inp, 'kcMult');
      // LazyBear's script widens the Bollinger Bands with the KC factor, not the BB one; kept so the dots match his.
      const basis = ta.sma(close, bbLen);
      const dev = ta.stdev(close, bbLen).map((v) => v * kcMult);
      const ma = ta.sma(close, kcLen);
      const range = inp.useTrueRange === false ? bars.map((b) => b.high - b.low) : ta.trueRange(bars);
      const rangeMa = ta.sma(range, kcLen);
      const hh = ta.highest(high, kcLen);
      const ll = ta.lowest(low, kcLen);
      const delta = close.map((c, i) => c - ((hh[i] + ll[i]) / 2 + ma[i]) / 2);
      const val = ta.linreg(delta, kcLen, 0);
      const n = bars.length;
      const sqzOn: number[] = new Array(n).fill(NaN);
      const sqzOff: number[] = new Array(n).fill(NaN);
      const noSqz: number[] = new Array(n).fill(NaN);
      for (let i = 0; i < n; i++) {
        if (![basis[i], dev[i], ma[i], rangeMa[i]].every(Number.isFinite)) continue;
        const upperBB = basis[i] + dev[i];
        const lowerBB = basis[i] - dev[i];
        const upperKC = ma[i] + rangeMa[i] * kcMult;
        const lowerKC = ma[i] - rangeMa[i] * kcMult;
        if (lowerBB > lowerKC && upperBB < upperKC) sqzOn[i] = 0;
        else if (lowerBB < lowerKC && upperBB > upperKC) sqzOff[i] = 0;
        else noSqz[i] = 0;
      }
      const palette = val.map((v, i) => {
        const prev = i > 0 && Number.isFinite(val[i - 1]) ? val[i - 1] : 0;
        return v > 0 ? (v > prev ? 0 : 1) : v < prev ? 2 : 3;
      });
      return { plots: { val, sqzOn, sqzOff, noSqz }, palette: { val: palette } };
    },
  },
  ...(
    [
      ['SMC', 'Smart money concepts', 'SMC', 'Order blocks, fair value gaps and structure breaks (BOS / CHoCH).'],
      ['SUPPLY_DEMAND', 'Supply and demand zones', 'S&D', 'Zones left by strong displacement moves, marked fresh or tested.'],
      ['LIQUIDITY_SWEEP', 'Liquidity sweeps', 'Sweeps', 'Wicks that take a swing high or low and close back inside.'],
      ['PREMIUM_DISCOUNT', 'Premium / discount zones', 'P/D', 'The current range split at 50% into premium and discount.'],
      ['KILLZONES', 'ICT sessions and killzones', 'Killzones', 'Asian range with London and New York session windows.'],
      ['HTF_LEVELS', 'Higher timeframe levels', 'HTF levels', 'Previous day and week highs and lows, period opens and the Monday range.'],
      ['NAKED_POC', 'Naked POC', 'nPOC', 'Daily points of control that price has not traded back to yet.'],
      ['AVWAP', 'Anchored VWAP (auto swing)', 'AVWAP', 'VWAP anchored to the last major swing, with 1 and 2 standard deviation bands.'],
      ['CIPHER_A', 'EMA ribbon (Cipher A style)', 'Cipher A', 'Eight-EMA ribbon with trend and continuation markers.'],
    ] as const
  ).map(
    ([type, name, short, description]): IndicatorDef => ({
      type, name, short, description, category: 'custom', engine: 'canvas', pane: 'main', format: 'price', inputs: [], plots: [],
    })
  ),
  {
    // Not one of TradingView's: the liquidation heatmap of Coinglass and Hyblock, estimated from open interest
    // (src/shared/liqmap.ts has the model). Drawn by the engine under the bars; Chart.tsx loads the open interest.
    type: 'LIQUIDATION_HEATMAP', name: 'Liquidation heatmap', short: 'Liq heatmap', category: 'custom', engine: 'canvas', pane: 'main', format: 'price',
    description: 'Where leveraged positions would be liquidated, estimated from open interest as Coinglass does. A model, not exchange data.',
    inputs: [
      // Short names, as TradingView's inputs have: what each one means is in REPORT-liqmap.md and in the model's file.
      { id: 'style', name: 'Style', type: 'select', def: LIQ_STYLE_OPTIONS[0], options: LIQ_STYLE_OPTIONS, quiet: true },
      { id: 'oiPerp', name: "Perpetual's open interest on spot symbols", type: 'bool', def: true, quiet: true },
      { id: 'entry', name: 'Entry price', type: 'select', def: LIQ_ENTRY_OPTIONS[0], options: LIQ_ENTRY_OPTIONS, quiet: true },
      { id: 'split', name: 'Longs / shorts', type: 'select', def: LIQ_SPLIT_OPTIONS[0], options: LIQ_SPLIT_OPTIONS, quiet: true },
      ...LIQ_DEFAULT_TIERS.flatMap((tier, i): InputDef[] => [
        { id: `lev${i + 1}`, name: `Tier ${i + 1}: leverage`, type: 'int', def: tier.leverage, min: 1, max: 200, step: 1, quiet: true },
        { id: `w${i + 1}`, name: `Tier ${i + 1}: share (%)`, type: 'float', def: tier.weight, min: 0, max: 100, step: 5, quiet: true },
        { id: `mmr${i + 1}`, name: `Tier ${i + 1}: maint. margin (%)`, type: 'float', def: tier.mmr * 100, min: 0, max: 10, step: 0.1, quiet: true },
      ]),
      { id: 'halfLife', name: 'Fade half-life (days)', type: 'float', def: 0, min: 0, max: 365, step: 0.5, quiet: true },
      { id: 'levels', name: 'Liquidation levels', type: 'int', def: 6, min: 0, max: 20, step: 1, quiet: true },
    ],
    plots: [],
  },
];

/** The heatmap's drawing style from its inputs. */
export function liqStyle(inputs: Record<string, InputValue>): 'bands' | 'heatmap' {
  return inputs.style === LIQ_STYLE_OPTIONS[1] ? 'heatmap' : 'bands';
}

/** The model's settings from the heatmap's inputs. */
export function liqSettings(inputs: Record<string, InputValue>): LiqSettings {
  return {
    ...LIQ_DEFAULTS,
    tiers: LIQ_DEFAULT_TIERS.map((_, i) => ({ leverage: num(inputs, `lev${i + 1}`), weight: num(inputs, `w${i + 1}`), mmr: num(inputs, `mmr${i + 1}`) / 100 })),
    entry: inputs.entry === LIQ_ENTRY_OPTIONS[1] ? 'close' : 'typical',
    split: inputs.split === LIQ_SPLIT_OPTIONS[1] ? 'taker' : 'even',
    halfLifeMs: Math.max(0, num(inputs, 'halfLife')) * 86_400_000,
  };
}

// ---------------------------------------------------------------------------
// Compare / Add symbol (TradingView's Overlay study) and the US recessions
// ---------------------------------------------------------------------------

export type CompareMode = 'percent' | 'scale' | 'pane';
export const COMPARE_TYPES: Record<CompareMode, string> = { percent: 'CMP', scale: 'CMP_SCALE', pane: 'CMP_PANE' };

/**
 * The colours of compared symbols in TradingView's order (chunk 81242: the rotator `Ko` over the list `jo`): the
 * first line keeps the Overlay study's default, tan orange 700, the next ones take the list from its start.
 */
const COMPARE_FIRST_COLOR = '#F57C00';
const COMPARE_COLORS = [
  '#3179F5', '#00C853', '#FF9800', '#26C6DA', '#C51162', '#FBC02D', '#2BD9BC', '#FF4081',
  '#82B1FF', '#AA00FF', '#FF3333', '#089981', '#EA80FC', '#7C4DFF', '#EF6C00',
];

/** Another symbol's closes on the chart's own bars (see `alignCloses`). */
function alignCompare(bars: KLineBar[], other: KLineBar[] | undefined, interval: string): number[] {
  return alignCloses(bars.map((b) => b.timestamp), other, intervalMs(interval));
}

/** 1 for the bars the US recessions shade, NaN for the others (see `recessionMarks`). */
function recessionBars(bars: KLineBar[], periods: RecessionPeriod[] | undefined, interval: string): number[] {
  const iv = intervalDef(interval);
  return recessionMarks(bars.map((b) => b.timestamp), periods, intervalMs(interval), iv.unit === 'M' ? iv.span : 0);
}

const compareDef = (mode: CompareMode): IndicatorDef => ({
  type: COMPARE_TYPES[mode], name: 'Compare', short: 'Compare', category: 'technicals', engine: 'series', pane: mode === 'pane' ? 'sub' : 'main', format: 'price',
  description: "Another symbol's line on the chart (Compare or add symbol).",
  inputs: [{ id: 'symbol', name: 'Symbol', type: 'symbol', def: '', quiet: true }],
  // TradingView's Overlay study: a line of the closes, 2px.
  plots: [line('plot', 'Line', COMPARE_FIRST_COLOR, { width: 2 })],
  compare: mode,
  hidden: true,
  compute: (bars, inputs, ctx) => ({ plots: { plot: alignCompare(bars, ctx.external?.(String(inputs.symbol)), ctx.interval) } }),
});

INDICATORS.push(compareDef('percent'), compareDef('scale'), compareDef('pane'), {
  // TradingView has no built-in for it (its users plot FRED:USRECD or a community script): the look is FRED's own,
  // grey bands behind the series, drawn as Pine's bgcolor does, one bar slot per marked bar.
  type: 'RECESSIONS', name: 'US recessions', short: 'US recessions', category: 'technicals', engine: 'series', pane: 'main', format: 'price',
  description: 'Grey bands over the recessions of the United States as the NBER dates them (FRED series USRECD).',
  inputs: [],
  plots: [],
  fills: [{ id: 'band', title: 'Recession', a: '', b: '', color: 'rgba(120, 123, 134, 0.2)' }],
  compute: (bars, _inputs, ctx) => ({ plots: { band: recessionBars(bars, ctx.recessions, ctx.interval) } }),
});

const BY_TYPE = new Map(INDICATORS.map((d) => [d.type, d]));

/** The symbol a Compare instance draws, null for any other indicator. */
export function compareSymbol(inst: IndicatorInstance): string | null {
  const symbol = inst.inputs?.symbol;
  return BY_TYPE.get(inst.type)?.compare && typeof symbol === 'string' && symbol ? symbol : null;
}

/** A new Compare instance for `symbol`, in the next colour of TradingView's rotation. */
export function newCompareInstance(symbol: string, mode: CompareMode, existing: IndicatorInstance[]): IndicatorInstance {
  const type = COMPARE_TYPES[mode];
  const ids = new Set(existing.map((i) => i.id));
  let n = 1;
  while (ids.has(`${type}_${n}`)) n++;
  const inst: IndicatorInstance = { id: `${type}_${n}`, type, visible: true, inputs: { symbol } };
  const offset = existing.filter((i) => compareSymbol(i) !== null).length;
  if (offset > 0) inst.styles = { plot: { color: COMPARE_COLORS[(offset - 1) % COMPARE_COLORS.length] } };
  return inst;
}

export function indicatorDef(type: string): IndicatorDef | undefined {
  return BY_TYPE.get(type);
}

/** Why an indicator cannot be shown for a data source (null = it can). */
/** Where the bars come from; only Binance publishes taker buy volume. */
export type DataSource = 'binance' | 'hyperliquid' | 'bybit' | 'okx' | 'dex' | 'alpaca' | 'tv' | 'spread';
const DATA_SOURCE_NAMES: Record<DataSource, string> = { binance: 'Binance', hyperliquid: 'Hyperliquid', bybit: 'Bybit', okx: 'OKX', dex: 'on-chain pools', alpaca: 'Alpaca', tv: "TradingView's feed", spread: 'spreads' };

export function unavailableReason(def: IndicatorDef, source: DataSource): string | null {
  if (source === 'binance' || !def.requires) return null;
  const name = DATA_SOURCE_NAMES[source];
  if (def.requires === 'takerVolume') {
    // A spread's volume is the legs' volumes added up: there is no buy or sell side to it.
    const who = source === 'dex' ? 'the candles of a pool do' : source === 'spread' ? 'a spread does' : `${name} does`;
    return `Not available for ${name}: it needs taker buy/sell volume, which ${who} not ${source === 'spread' ? 'have' : 'publish'}.`;
  }
  return `Not available for ${name}: this model is built for Binance data.`;
}

/** The instance's inputs with the defaults filled in. */
export function instanceInputs(def: IndicatorDef, inst: IndicatorInstance): Record<string, InputValue> {
  const out: Record<string, InputValue> = {};
  for (const input of def.inputs) {
    const v = inst.inputs?.[input.id];
    if (v === undefined || typeof v !== typeof input.def) {
      out[input.id] = input.def;
    } else if (typeof v === 'number') {
      const n = Number.isFinite(v) ? v : (input.def as number);
      out[input.id] = Math.min(input.max ?? Infinity, Math.max(input.min ?? -Infinity, n));
    } else if (input.options && typeof v === 'string' && !input.options.includes(v)) {
      out[input.id] = input.def;
    } else {
      out[input.id] = v;
    }
  }
  return out;
}

/** Input values shown after the title in the legend ("14 close"). */
export function legendArgs(def: IndicatorDef, inst: IndicatorInstance): string[] {
  const inputs = instanceInputs(def, inst);
  return def.inputs
    .filter((i) => !i.quiet && i.type !== 'bool')
    .map((i) => {
      const v = inputs[i.id];
      if (def.type === 'PIVOTS' && i.id === 'kind') return String(v).slice(0, 4);
      return String(v);
    });
}

export interface ResolvedPlot extends PlotDef {
  visible: boolean;
  /** Palette colours after the user's overrides. */
  colors: string[];
}

/** A plot's definition with the instance's Style-tab overrides applied. */
export function resolvePlot(def: PlotDef, style: PlotStyle | undefined): ResolvedPlot {
  const colors = (def.palette ?? [{ title: def.title, color: def.color }]).map((p, i) => style?.colors?.[i] ?? (i === 0 ? style?.color : i === 1 ? style?.color2 : undefined) ?? p.color);
  return {
    ...def,
    kind: (style?.kind as PlotKind | undefined) ?? def.kind,
    color: colors[0],
    width: style?.width ?? def.width ?? 1,
    lineStyle: style?.lineStyle ?? def.lineStyle ?? 0,
    visible: style?.visible ?? !def.off,
    colors,
  };
}

export function resolveLevel(def: LevelDef, style: PlotStyle | undefined): LevelDef & { visible: boolean; width: number } {
  return {
    ...def,
    value: style?.value ?? def.value,
    color: style?.color ?? def.color,
    lineStyle: style?.lineStyle ?? def.lineStyle,
    width: style?.width ?? 1,
    visible: style?.visible ?? true,
  };
}

export function resolveFill(def: FillDef, style: PlotStyle | undefined): FillDef & { visible: boolean } {
  return { ...def, color: style?.color ?? def.color, color2: style?.color2 ?? def.color2, visible: style?.visible ?? true };
}

/** A new instance for `type`, or null when it is a singleton already on the chart. */
export function newInstance(type: string, existing: IndicatorInstance[]): IndicatorInstance | null {
  const def = BY_TYPE.get(type);
  if (!def) return null;
  if (def.engine === 'canvas') {
    return existing.some((i) => i.type === type) ? null : { id: type, type, visible: true };
  }
  const ids = new Set(existing.map((i) => i.id));
  let id = type;
  let n = 1;
  while (ids.has(id)) id = `${type}_${++n}`;
  return { id, type, visible: true };
}

export const DEFAULT_INDICATORS: IndicatorInstance[] = [{ id: 'VOL', type: 'VOL', visible: true }];

/** Whether the instance is shown on `interval` (Visibility tab). */
export function visibleOnInterval(inst: IndicatorInstance, interval: string): boolean {
  const v = inst.visibility;
  if (!v) return true;
  const iv = intervalDef(interval);
  const rule =
    iv.unit === 's' ? v.seconds : iv.unit === 'm' ? v.minutes : iv.unit === 'h' ? v.hours : iv.unit === 'd' ? v.days
    : iv.unit === 'w' ? v.weeks : v.months;
  if (!rule) return true;
  return rule[0] && iv.span >= rule[1] && iv.span <= rule[2];
}

/** Whether the indicator is drawn in a pane of its own under the price pane. */
export function hasOwnPane(inst: IndicatorInstance): boolean {
  const def = BY_TYPE.get(inst.type);
  return def?.pane === 'sub' && def.engine === 'series';
}

/**
 * Pane heights saved before the pins (Nov 23) were TradingView's stretch factors, `stretch` on an indicator and
 * `mainStretch` on the chart: they become pins that leave the chart as it looks (paneModel.ts).
 */
function pinLegacyPaneHeights(instances: IndicatorInstance[], legacyStretch: Map<string, number>, legacyMainStretch: number | undefined): void {
  if (instances.some((inst) => inst.paneShare !== undefined)) return;
  const subs = instances.filter(hasOwnPane);
  const pins = pinsFromFactors(legacyMainStretch, subs.map((inst) => legacyStretch.get(inst.id)));
  subs.forEach((inst, k) => {
    inst.paneShare = pins[k];
  });
}

/**
 * The saved indicator list with everything unknown dropped. `legacyMainStretch` is the main pane's stretch factor of
 * a chart saved before the pins, for the heights of that chart's panes.
 */
export function sanitizeInstances(raw: unknown, legacyMainStretch?: number): IndicatorInstance[] | null {
  if (!Array.isArray(raw)) return null;
  const out: IndicatorInstance[] = [];
  const ids = new Set<string>();
  const legacyStretch = new Map<string, number>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const i = item as IndicatorInstance;
    if (typeof i.id !== 'string' || typeof i.type !== 'string' || !BY_TYPE.has(i.type) || ids.has(i.id)) continue;
    // A Compare study is nothing without its symbol.
    if (BY_TYPE.get(i.type)?.compare && !(i.inputs && typeof i.inputs.symbol === 'string' && i.inputs.symbol)) continue;
    ids.add(i.id);
    const stretch = (item as { stretch?: unknown }).stretch;
    if (typeof stretch === 'number' && isFinite(stretch) && stretch > 0) legacyStretch.set(i.id, stretch);
    out.push({
      id: i.id,
      type: i.type,
      visible: i.visible !== false,
      inputs: i.inputs && typeof i.inputs === 'object' ? i.inputs : undefined,
      styles: i.styles && typeof i.styles === 'object' ? i.styles : undefined,
      precision: typeof i.precision === 'number' ? i.precision : undefined,
      labels: typeof i.labels === 'boolean' ? i.labels : undefined,
      values: typeof i.values === 'boolean' ? i.values : undefined,
      args: typeof i.args === 'boolean' ? i.args : undefined,
      visibility: i.visibility && typeof i.visibility === 'object' ? i.visibility : undefined,
      opacity: typeof i.opacity === 'number' ? i.opacity : undefined,
      paneShare: typeof i.paneShare === 'number' && i.paneShare > 0 && i.paneShare < 1 ? i.paneShare : undefined,
    });
  }
  pinLegacyPaneHeights(out, legacyStretch, legacyMainStretch);
  return out;
}

interface LegacyInstance {
  id?: string;
  type?: string;
  visible?: boolean;
  params?: number[];
  opacity?: number;
}

/** Instances saved by the klinecharts versions (type + positional params) as today's instances. */
export function migrateLegacyInstances(raw: unknown): IndicatorInstance[] | null {
  if (!Array.isArray(raw)) return null;
  const out: IndicatorInstance[] = [];
  const add = (type: string, visible: boolean, inputs?: Record<string, InputValue>, opacity?: number) => {
    const inst = newInstance(type, out);
    if (inst) out.push({ ...inst, visible, inputs, opacity });
  };
  for (const item of raw) {
    const legacy: LegacyInstance = typeof item === 'string' ? { type: item } : (item as LegacyInstance) ?? {};
    const { type, params = [] } = legacy;
    if (typeof type !== 'string') continue;
    const visible = legacy.visible !== false;
    const p = (i: number, fallback: number) => (typeof params[i] === 'number' && params[i] > 0 ? params[i] : fallback);
    switch (type) {
      case 'MA': case 'EMA': case 'RSI': case 'WR':
        (params.length > 0 ? params : [type === 'MA' || type === 'EMA' ? 9 : 14]).forEach((len) => add(type, visible, { length: len }));
        break;
      case 'SMA': add('SMMA', visible, { length: p(0, 7) }); break;
      case 'BOLL': add('BB', visible, { length: p(0, 20), mult: p(1, 2) }); break;
      case 'MACD': add('MACD', visible, { fast: p(0, 12), slow: p(1, 26), signal: p(2, 9) }); break;
      case 'KDJ': add('STOCH', visible, { length: p(0, 14), smoothK: p(1, 1), smoothD: p(2, 3) }); break;
      case 'CCI': add('CCI', visible, { length: p(0, 20) }); break;
      case 'ATR': add('ATR', visible, { length: p(0, 14) }); break;
      case 'DMI': add('DMI', visible, { diLength: p(0, 14), adxLength: p(1, 14) }); break;
      case 'SAR': add('SAR', visible, { start: p(0, 2) / 100, increment: p(1, 2) / 100, max: p(2, 20) / 100 }); break;
      case 'ROC': add('ROC', visible, { length: p(0, 9) }); break;
      case 'MTM': add('MOM', visible, { length: p(0, 10) }); break;
      case 'TRIX': add('TRIX', visible, { length: p(0, 18) }); break;
      case 'VOL': add('VOL', visible, params.length > 0 ? { maLength: p(0, 20) } : undefined); break;
      default:
        if (BY_TYPE.has(type)) add(type, visible, undefined, legacy.opacity);
    }
  }
  return out;
}