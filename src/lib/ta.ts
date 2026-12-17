/**
 * Technical-analysis maths on plain number arrays (NaN = no value), written to
 * give the same numbers as TradingView's built-in indicators (Pine `ta.*`).
 */

export interface OHLCV {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type Series = number[];

export const SOURCES = ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'] as const;
export type SourceName = (typeof SOURCES)[number];

export function source(bars: OHLCV[], name: string): Series {
  return bars.map(bar => sourceValue(bar, name));
}

export function sourceValue(b: OHLCV, name: string): number {
  switch (name) {
    case 'open':
      return b.open;
    case 'high':
      return b.high;
    case 'low':
      return b.low;
    case 'hl2':
      return (b.high + b.low) / 2;
    case 'hlc3':
      return (b.high + b.low + b.close) / 3;
    case 'ohlc4':
      return (b.open + b.high + b.low + b.close) / 4;
    case 'hlcc4':
      return (b.high + b.low + b.close + b.close) / 4;
    default:
      return b.close;
  }
}

const nan = (n: number): Series => new Array<number>(n).fill(NaN);

export function sma(src: Series, len: number): Series {
  const out = nan(src.length);
  if (len < 1) return out;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (Number.isNaN(v)) {
      sum = 0;
      count = 0;
      continue;
    }
    sum += v;
    count++;
    if (count > len) {
      sum -= src[i - len];
      count = len;
    }
    if (count === len) out[i] = sum / len;
  }
  return out;
}

/** Exponential smoothing seeded with the SMA of the first `len` values (as `ta.ema` / `ta.rma`). */
function smooth(src: Series, len: number, alpha: number): Series {
  const out = nan(src.length);
  if (len < 1) return out;
  let prev = NaN;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (Number.isNaN(v)) continue;
    if (Number.isNaN(prev)) {
      sum += v;
      count++;
      if (count === len) {
        prev = sum / len;
        out[i] = prev;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

export function ema(src: Series, len: number): Series {
  return smooth(src, len, 2 / (len + 1));
}

/** Wilder's moving average (RSI, ATR, ADX). */
export function rma(src: Series, len: number): Series {
  return smooth(src, len, 1 / len);
}

export function wma(src: Series, len: number): Series {
  const out = nan(src.length);
  if (len < 1) return out;
  const denom = (len * (len + 1)) / 2;
  for (let i = len - 1; i < src.length; i++) {
    let sum = 0;
    let ok = true;
    for (let j = 0; j < len; j++) {
      const v = src[i - j];
      if (Number.isNaN(v)) {
        ok = false;
        break;
      }
      sum += v * (len - j);
    }
    if (ok) out[i] = sum / denom;
  }
  return out;
}

export function vwma(src: Series, volume: Series, len: number): Series {
  const pv = sma(src.map((v, i) => v * volume[i]), len);
  const vol = sma(volume, len);
  return pv.map((v, i) => (vol[i] ? v / vol[i] : NaN));
}

export type MaType = 'SMA' | 'EMA' | 'SMMA (RMA)' | 'WMA' | 'VWMA';

export function ma(type: string, src: Series, len: number, volume?: Series): Series {
  switch (type) {
    case 'EMA':
      return ema(src, len);
    case 'SMMA (RMA)':
    case 'RMA':
      return rma(src, len);
    case 'WMA':
      return wma(src, len);
    case 'VWMA':
      return volume ? vwma(src, volume, len) : sma(src, len);
    default:
      return sma(src, len);
  }
}

/** Population standard deviation over `len` bars (as `ta.stdev`). */
export function stdev(src: Series, len: number): Series {
  const out = nan(src.length);
  const mean = sma(src, len);
  for (let i = len - 1; i < src.length; i++) {
    const m = mean[i];
    if (Number.isNaN(m)) continue;
    let sum = 0;
    for (let j = 0; j < len; j++) {
      const d = src[i - j] - m;
      sum += d * d;
    }
    out[i] = Math.sqrt(sum / len);
  }
  return out;
}

export function highest(src: Series, len: number): Series {
  const out = nan(src.length);
  for (let i = len - 1; i < src.length; i++) {
    let m = -Infinity;
    for (let j = 0; j < len; j++) {
      const v = src[i - j];
      if (Number.isNaN(v)) {
        m = NaN;
        break;
      }
      if (v > m) m = v;
    }
    out[i] = m;
  }
  return out;
}

export function lowest(src: Series, len: number): Series {
  const out = nan(src.length);
  for (let i = len - 1; i < src.length; i++) {
    let m = Infinity;
    for (let j = 0; j < len; j++) {
      const v = src[i - j];
      if (Number.isNaN(v)) {
        m = NaN;
        break;
      }
      if (v < m) m = v;
    }
    out[i] = m;
  }
  return out;
}

export function change(src: Series, len = 1): Series {
  return src.map((v, i) => (i >= len ? v - src[i - len] : NaN));
}

export function trueRange(bars: OHLCV[]): Series {
  return bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const pc = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  });
}

export function atr(bars: OHLCV[], len: number, smoothing = 'RMA'): Series {
  return ma(smoothing, trueRange(bars), len);
}

export function rsi(src: Series, len: number): Series {
  const ch = change(src);
  const up = rma(ch.map((v) => (Number.isNaN(v) ? NaN : Math.max(v, 0))), len);
  const down = rma(ch.map((v) => (Number.isNaN(v) ? NaN : Math.max(-v, 0))), len);
  return up.map((u, i) => {
    const d = down[i];
    if (Number.isNaN(u) || Number.isNaN(d)) return NaN;
    if (d === 0) return 100;
    if (u === 0) return 0;
    return 100 - 100 / (1 + u / d);
  });
}

/** Raw stochastic: where `src` sits in the high-low range of the last `len` bars, 0..100. */
export function stoch(src: Series, high: Series, low: Series, len: number): Series {
  const hh = highest(high, len);
  const ll = lowest(low, len);
  return src.map((v, i) => {
    const range = hh[i] - ll[i];
    if (Number.isNaN(range) || Number.isNaN(v)) return NaN;
    return range === 0 ? 0 : (100 * (v - ll[i])) / range;
  });
}

export function cumulative(src: Series): Series {
  let sum = 0;
  return src.map((v) => {
    if (!Number.isNaN(v)) sum += v;
    return sum;
  });
}

/** Mean absolute deviation from the moving average (CCI). */
export function meanDeviation(src: Series, len: number): Series {
  const out = nan(src.length);
  const mean = sma(src, len);
  for (let i = len - 1; i < src.length; i++) {
    const m = mean[i];
    if (Number.isNaN(m)) continue;
    let sum = 0;
    for (let j = 0; j < len; j++) sum += Math.abs(src[i - j] - m);
    out[i] = sum / len;
  }
  return out;
}

export interface DmiResult {
  plus: Series;
  minus: Series;
  adx: Series;
}

export function dmi(bars: OHLCV[], diLen: number, adxLen: number): DmiResult {
  const n = bars.length;
  const plusDm = nan(n);
  const minusDm = nan(n);
  for (let i = 1; i < n; i++) {
    const up = bars[i].high - bars[i - 1].high;
    const down = bars[i - 1].low - bars[i].low;
    plusDm[i] = up > down && up > 0 ? up : 0;
    minusDm[i] = down > up && down > 0 ? down : 0;
  }
  const tr = rma(trueRange(bars).map((v, i) => (i === 0 ? NaN : v)), diLen);
  const p = rma(plusDm, diLen);
  const m = rma(minusDm, diLen);
  const plus = p.map((v, i) => (tr[i] ? (100 * v) / tr[i] : NaN));
  const minus = m.map((v, i) => (tr[i] ? (100 * v) / tr[i] : NaN));
  const dx = plus.map((v, i) => {
    const sum = v + minus[i];
    if (Number.isNaN(sum)) return NaN;
    return (100 * Math.abs(v - minus[i])) / (sum === 0 ? 1 : sum);
  });
  return { plus, minus, adx: rma(dx, adxLen) };
}

export interface SupertrendResult {
  up: Series;
  down: Series;
}

export function supertrend(bars: OHLCV[], atrLen: number, factor: number): SupertrendResult {
  const n = bars.length;
  const a = atr(bars, atrLen);
  const up = nan(n);
  const down = nan(n);
  let upper = NaN;
  let lower = NaN;
  let dir = 1;
  let prev = NaN;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(a[i])) continue;
    const mid = (bars[i].high + bars[i].low) / 2;
    let bu = mid + factor * a[i];
    let bl = mid - factor * a[i];
    const pc = i > 0 ? bars[i - 1].close : bars[i].close;
    if (!Number.isNaN(lower)) bl = bl > lower || pc < lower ? bl : lower;
    if (!Number.isNaN(upper)) bu = bu < upper || pc > upper ? bu : upper;
    if (Number.isNaN(prev)) dir = 1;
    else if (prev === upper) dir = bars[i].close > bu ? -1 : 1;
    else dir = bars[i].close < bl ? 1 : -1;
    upper = bu;
    lower = bl;
    prev = dir === -1 ? bl : bu;
    if (dir === -1) up[i] = bl;
    else down[i] = bu;
  }
  return { up, down };
}

export function parabolicSar(bars: OHLCV[], start: number, inc: number, max: number): Series {
  const n = bars.length;
  const out = nan(n);
  if (n < 2) return out;
  let long = bars[1].close >= bars[0].close;
  let sar = long ? bars[0].low : bars[0].high;
  let ep = long ? bars[1].high : bars[1].low;
  let af = start;
  out[1] = sar;
  for (let i = 2; i < n; i++) {
    sar = sar + af * (ep - sar);
    if (long) {
      sar = Math.min(sar, bars[i - 1].low, bars[i - 2].low);
      if (bars[i].low < sar) {
        long = false;
        sar = ep;
        ep = bars[i].low;
        af = start;
      } else if (bars[i].high > ep) {
        ep = bars[i].high;
        af = Math.min(max, af + inc);
      }
    } else {
      sar = Math.max(sar, bars[i - 1].high, bars[i - 2].high);
      if (bars[i].high > sar) {
        long = true;
        sar = ep;
        ep = bars[i].high;
        af = start;
      } else if (bars[i].low < ep) {
        ep = bars[i].low;
        af = Math.min(max, af + inc);
      }
    }
    out[i] = sar;
  }
  return out;
}

/** Shifts a series by `offset` bars (positive = to the right); the result has `length` entries. */
export function shift(src: Series, offset: number, length = src.length): Series {
  const out = nan(length);
  for (let i = 0; i < src.length; i++) {
    const j = i + offset;
    if (j >= 0 && j < length) out[j] = src[i];
  }
  return out;
}

const DAY = 86_400_000;

/** Start of the anchor period that `ts` belongs to (VWAP, pivots). */
export function periodStart(ts: number, period: 'session' | 'week' | 'month' | 'quarter' | 'year'): number {
  const d = new Date(ts);
  switch (period) {
    case 'week': {
      const day = Math.floor(ts / DAY) * DAY;
      const dow = (new Date(day).getUTCDay() + 6) % 7;
      return day - dow * DAY;
    }
    case 'month':
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    case 'quarter':
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - (d.getUTCMonth() % 3), 1);
    case 'year':
      return Date.UTC(d.getUTCFullYear(), 0, 1);
    default:
      return Math.floor(ts / DAY) * DAY;
  }
}

export interface VwapResult {
  vwap: Series;
  upper: Series[];
  lower: Series[];
}

export function vwap(
  bars: OHLCV[],
  src: Series,
  anchor: 'session' | 'week' | 'month' | 'quarter' | 'year',
  multipliers: number[]
): VwapResult {
  const n = bars.length;
  const out = nan(n);
  const upper = multipliers.map(() => nan(n));
  const lower = multipliers.map(() => nan(n));
  let period = NaN;
  let pv = 0;
  let vol = 0;
  let pv2 = 0;
  for (let i = 0; i < n; i++) {
    const start = periodStart(bars[i].timestamp, anchor);
    if (start !== period) {
      period = start;
      pv = 0;
      vol = 0;
      pv2 = 0;
    }
    const v = bars[i].volume;
    pv += src[i] * v;
    pv2 += src[i] * src[i] * v;
    vol += v;
    if (vol <= 0) continue;
    const mean = pv / vol;
    out[i] = mean;
    const dev = Math.sqrt(Math.max(0, pv2 / vol - mean * mean));
    multipliers.forEach((m, k) => {
      upper[k][i] = mean + dev * m;
      lower[k][i] = mean - dev * m;
    });
  }
  return { vwap: out, upper, lower };
}

/** Heikin Ashi candles of a bar list. */
export function heikinAshi<T extends OHLCV>(bars: T[]): T[] {
  const out: T[] = [];
  let prevOpen = NaN;
  let prevClose = NaN;
  for (const b of bars) {
    const close = (b.open + b.high + b.low + b.close) / 4;
    const open = Number.isNaN(prevOpen) ? (b.open + b.close) / 2 : (prevOpen + prevClose) / 2;
    out.push({ ...b, open, close, high: Math.max(b.high, open, close), low: Math.min(b.low, open, close) });
    prevOpen = open;
    prevClose = close;
  }
  return out;
}

/** Live transform: never seed from a previously rendered version of this same candle. */
export function updateHeikin<T extends OHLCV>(view: T[], bar: T, index: number) {
  const previous = view[index - 1];
  const open = previous && !Number.isNaN(previous.open) ? (previous.open + previous.close) / 2 : (bar.open + bar.close) / 2;
  const close = sourceValue(bar, 'ohlc4');
  view[index] = { ...bar, open, close, high: Math.max(bar.high, open, close), low: Math.min(bar.low, open, close) };
}

export interface PivotPeriod {
  /** First bar of the period the levels apply to, and one past its last bar. */
  from: number;
  to: number;
  levels: Record<string, number>;
}

/** Pivot levels for each higher-timeframe period, from the previous period's high, low and close. */
export function pivotPoints(
  bars: OHLCV[],
  period: 'session' | 'week' | 'month' | 'quarter' | 'year',
  kind: string,
  maxPeriods: number
): PivotPeriod[] {
  interface Agg {
    start: number;
    from: number;
    to: number;
    open: number;
    high: number;
    low: number;
    close: number;
  }
  const periods: Agg[] = [];
  bars.forEach((b, i) => {
    const start = periodStart(b.timestamp, period);
    const last = periods[periods.length - 1];
    if (!last || last.start !== start) {
      periods.push({ start, from: i, to: i + 1, open: b.open, high: b.high, low: b.low, close: b.close });
    } else {
      last.to = i + 1;
      if (b.high > last.high) last.high = b.high;
      if (b.low < last.low) last.low = b.low;
      last.close = b.close;
    }
  });
  const out: PivotPeriod[] = [];
  for (let k = Math.max(1, periods.length - maxPeriods); k < periods.length; k++) {
    const prev = periods[k - 1];
    const cur = periods[k];
    const { high: h, low: l, close: c } = prev;
    const range = h - l;
    const levels: Record<string, number> = {};
    if (kind === 'Fibonacci') {
      const p = (h + l + c) / 3;
      levels.P = p;
      [0.382, 0.618, 1].forEach((f, j) => {
        levels[`R${j + 1}`] = p + f * range;
        levels[`S${j + 1}`] = p - f * range;
      });
    } else if (kind === 'Woodie') {
      const p = (h + l + 2 * cur.open) / 4;
      levels.P = p;
      levels.R1 = 2 * p - l;
      levels.S1 = 2 * p - h;
      levels.R2 = p + range;
      levels.S2 = p - range;
      levels.R3 = h + 2 * (p - l);
      levels.S3 = l - 2 * (h - p);
      levels.R4 = levels.R3 + range;
      levels.S4 = levels.S3 - range;
    } else if (kind === 'Classic') {
      const p = (h + l + c) / 3;
      levels.P = p;
      levels.R1 = 2 * p - l;
      levels.S1 = 2 * p - h;
      levels.R2 = p + range;
      levels.S2 = p - range;
      levels.R3 = p + 2 * range;
      levels.S3 = p - 2 * range;
      levels.R4 = p + 3 * range;
      levels.S4 = p - 3 * range;
    } else if (kind === 'Camarilla') {
      const p = (h + l + c) / 3;
      levels.P = p;
      [1 / 12, 1 / 6, 1 / 4, 1 / 2].forEach((f, j) => {
        levels[`R${j + 1}`] = c + 1.1 * range * f;
        levels[`S${j + 1}`] = c - 1.1 * range * f;
      });
    } else if (kind === 'DM') {
      const x = c < prev.open ? h + 2 * l + c : c > prev.open ? 2 * h + l + c : h + l + 2 * c;
      levels.P = x / 4;
      levels.R1 = x / 2 - l;
      levels.S1 = x / 2 - h;
    } else {
      // Traditional
      const p = (h + l + c) / 3;
      levels.P = p;
      levels.R1 = 2 * p - l;
      levels.S1 = 2 * p - h;
      levels.R2 = p + range;
      levels.S2 = p - range;
      levels.R3 = 2 * p + (h - 2 * l);
      levels.S3 = 2 * p - (2 * h - l);
      levels.R4 = 3 * p + (h - 3 * l);
      levels.S4 = 3 * p - (3 * h - l);
      levels.R5 = 4 * p + (h - 4 * l);
      levels.S5 = 4 * p - (4 * h - l);
    }
    out.push({ from: cur.from, to: cur.to, levels });
  }
  return out;
}

/** Pine `ta.linreg(src, len, offset)`: the least-squares line over the last `len` values, read at the latest bar minus `offset`. */
export function linreg(src: Series, len: number, offset = 0): Series {
  const out = nan(src.length);
  const sumX = (len * (len - 1)) / 2;
  const sumXX = ((len - 1) * len * (2 * len - 1)) / 6;
  const denom = len * sumXX - sumX * sumX;
  for (let i = len - 1; i < src.length; i++) {
    let sumY = 0;
    let sumXY = 0;
    let ok = true;
    for (let x = 0; x < len; x++) {
      const y = src[i - len + 1 + x];
      if (Number.isNaN(y)) {
        ok = false;
        break;
      }
      sumY += y;
      sumXY += x * y;
    }
    if (!ok) continue;
    const slope = denom === 0 ? 0 : (len * sumXY - sumX * sumY) / denom;
    const intercept = (sumY - slope * sumX) / len;
    out[i] = intercept + slope * (len - 1 - offset);
  }
  return out;
}
