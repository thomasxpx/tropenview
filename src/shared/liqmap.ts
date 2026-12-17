/**
 * Liquidation heatmap: where leveraged positions would be liquidated, estimated from open interest the way
 * Coinglass and Hyblock do it. A model, not exchange data: no exchange publishes its positions.
 *
 * The model, bar by bar over the chart's own bars:
 *   1. Open interest that rose over a bar is positions opened at that bar's price: the typical price (H+L+C)/3 by
 *      default, the close as the other choice. Their notional is the rise in contracts times that price.
 *   2. The new positions are split into longs and shorts, half each by default, or by the bar's taker buy share
 *      where the bars carry it, and each side is spread over leverage tiers by weight.
 *   3. A long of leverage L is liquidated at entry × (1 − 1/L + mmr), a short at entry × (1 + 1/L − mmr), with mmr
 *      the tier's maintenance margin rate. That notional is added to the price bucket of the level: its "heat".
 *      A level the bar itself closed beyond is left out: those positions did not live to the bar's end.
 *   4. A bucket is cleared once a later bar trades through it (its high and low, and the step from the bar before):
 *      those positions were liquidated.
 *   5. Open interest that fell over a bar is positions closed: every open bucket loses that share of its heat. What
 *      the bar's own liquidations (the buckets it cleared) explain of the fall is not taken off twice.
 *   6. With a half-life set, heat fades by half over that time (off by default).
 * The result is one column per bar with the heat alive at that bar's close, which is what the chart draws.
 *
 * Shared by the app and the unit tests: no DOM, explicit `.ts` imports only.
 */

export interface LiqTier {
  /** 10 = ten times leverage. */
  leverage: number;
  /** Share of the new positions that use this tier; the weights are scaled to add up to 1. */
  weight: number;
  /** Maintenance margin rate as a fraction (0.005 = 0.5 %). */
  mmr: number;
}

export interface LiqSettings {
  tiers: LiqTier[];
  /** The price the positions of a bar are taken to be opened at. */
  entry: 'typical' | 'close';
  /** How the new positions are split into longs and shorts. */
  split: 'even' | 'taker';
  /** Half-life of the heat in ms; 0 = it does not fade. */
  halfLifeMs: number;
  /** Height of a price bucket; 0 = chosen from the bars. */
  step: number;
  maxRows: number;
  maxCols: number;
}

/**
 * The defaults. Tiers: 10x, 25x, 50x and 100x holding 30, 30, 25 and 15 per cent of the new positions. Maintenance
 * margin 0.5 % on every tier: the rate of the first position bracket of the big perpetuals (Binance BTCUSDT 0.4 %,
 * Bybit 0.5 %), which is the bracket a position of ordinary size is in whatever its leverage.
 */
export const LIQ_DEFAULT_TIERS: LiqTier[] = [
  { leverage: 10, weight: 30, mmr: 0.005 },
  { leverage: 25, weight: 30, mmr: 0.005 },
  { leverage: 50, weight: 25, mmr: 0.005 },
  { leverage: 100, weight: 15, mmr: 0.005 },
];

export const LIQ_DEFAULTS: LiqSettings = {
  tiers: LIQ_DEFAULT_TIERS,
  entry: 'typical',
  split: 'even',
  halfLifeMs: 0,
  step: 0,
  maxRows: 1000,
  maxCols: 2500,
};

export interface LiqBar {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  takerBuyVolume?: number;
}

/** Open interest in contracts (base coin) at an instant, oldest first. */
export type OiRow = [time: number, oi: number];

export interface LiqField {
  /** Index of the bar the first column belongs to. */
  start: number;
  cols: number;
  rows: number;
  /** Lower edge of row 0 and the height of a row, in price. */
  priceMin: number;
  step: number;
  /** heat[col * rows + row]: USD that would be liquidated in that bucket, as of the close of bar `start + col`. */
  heat: Float32Array;
  /** The largest cell. */
  max: number;
  /** Close of each column's bar: buckets under it hold long liquidations, buckets over it short ones. */
  closes: Float64Array;
  /** The last column by side. */
  liveLong: Float64Array;
  liveShort: Float64Array;
  /** USD the model opened, cleared by a trade-through, took off as closed, left out as dead within their bar, and lost to fading. */
  totals: { opened: number; liquidated: number; closed: number; unplaced: number; faded: number };
}

export function longLiqPrice(entry: number, tier: LiqTier): number {
  return entry * (1 - 1 / tier.leverage + tier.mmr);
}

export function shortLiqPrice(entry: number, tier: LiqTier): number {
  return entry * (1 + 1 / tier.leverage - tier.mmr);
}

/** The tiers that can be liquidated at all (leverage of 1 or more, margin above the maintenance rate), weights scaled to 1. */
export function usableTiers(tiers: LiqTier[]): LiqTier[] {
  const ok = tiers.filter((t) => Number.isFinite(t.leverage) && t.leverage >= 1 && Number.isFinite(t.weight) && t.weight > 0 && Number.isFinite(t.mmr) && t.mmr >= 0 && 1 / t.leverage > t.mmr);
  const sum = ok.reduce((a, t) => a + t.weight, 0);
  return sum > 0 ? ok.map((t) => ({ ...t, weight: t.weight / sum })) : [];
}

/**
 * Open interest at the close of every bar (`times[i] + intervalMs`): on the straight line between the two samples
 * around that instant, so a chart of shorter bars than the samples spreads a change evenly; the last sample from
 * there on (the bar that is still open, a series that lags); NaN before the first sample.
 */
export function alignOi(times: number[], intervalMs: number, rows: OiRow[]): number[] {
  const out: number[] = new Array(times.length).fill(NaN);
  if (rows.length === 0) return out;
  let k = 0;
  for (let i = 0; i < times.length; i++) {
    const t = times[i] + intervalMs;
    if (t < rows[0][0]) continue;
    while (k + 1 < rows.length && rows[k + 1][0] <= t) k++;
    const [t0, v0] = rows[k];
    if (k + 1 >= rows.length || t <= t0) {
      out[i] = v0;
      continue;
    }
    const [t1, v1] = rows[k + 1];
    out[i] = v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }
  return out;
}

/** The next "round" number at or above `x`: 1, 2, 2.5 or 5 times a power of ten. */
export function niceStep(x: number): number {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(x)));
  const m = x / pow;
  const k = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
  // The division by a power of ten leaves digits such as 0.30000000000000004: cut them off.
  return Number((k * pow).toPrecision(12));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The field for `bars` with the open interest at each bar's close (`alignOi`). Null when no two bars in a row have
 * open interest, or no tier can be liquidated.
 */
export function buildLiqField(bars: LiqBar[], oi: number[], settings: LiqSettings = LIQ_DEFAULTS): LiqField | null {
  const tiers = usableTiers(settings.tiers);
  const n = Math.min(bars.length, oi.length);
  if (tiers.length === 0 || n < 2) return null;
  let start = -1;
  for (let i = 1; i < n; i++) {
    if (Number.isFinite(oi[i - 1]) && Number.isFinite(oi[i])) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  // The newest bars when there are more than the field may have columns for.
  start = Math.max(start, n - Math.max(1, settings.maxCols));

  let lo = Infinity;
  let hi = -Infinity;
  const ranges: number[] = [];
  for (let i = start; i < n; i++) {
    const b = bars[i];
    if (b.low < lo) lo = b.low;
    if (b.high > hi) hi = b.high;
    ranges.push(b.high - b.low);
  }
  if (!(lo > 0) || !Number.isFinite(hi)) return null;
  let reach = 0;
  for (const t of tiers) reach = Math.max(reach, 1 / t.leverage - t.mmr);
  const bottom = lo * (1 - reach);
  const top = hi * (1 + reach);
  const maxRows = Math.max(10, Math.floor(settings.maxRows));
  const fit = (top - bottom) / (maxRows - 2);
  // A bucket of a twelfth of an ordinary bar's range: thin levels, a few hundred of them over a month of hours.
  const wanted = settings.step > 0 ? settings.step : 0.08 * median(ranges);
  const step = niceStep(Math.max(wanted, fit));
  const priceMin = Math.floor(bottom / step) * step;
  const rows = Math.max(1, Math.ceil((top - priceMin) / step) + 1);
  const cols = n - start;

  const heat = new Float32Array(cols * rows);
  const closes = new Float64Array(cols);
  const long = new Float64Array(rows);
  const short = new Float64Array(rows);
  const totals = { opened: 0, liquidated: 0, closed: 0, unplaced: 0, faded: 0 };
  const rowOf = (price: number): number => Math.min(rows - 1, Math.max(0, Math.floor((price - priceMin) / step)));
  let max = 0;

  for (let i = start; i < n; i++) {
    const bar = bars[i];
    const prev = bars[i - 1];
    // 4. Whatever this bar traded through is liquidated: its range, and the step from the bar before.
    const r0 = rowOf(Math.min(bar.low, prev.close));
    const r1 = rowOf(Math.max(bar.high, prev.close));
    let sweptUnits = 0;
    for (let r = r0; r <= r1; r++) {
      const usd = long[r] + short[r];
      if (usd === 0) continue;
      totals.liquidated += usd;
      sweptUnits += usd / (priceMin + (r + 0.5) * step);
      long[r] = 0;
      short[r] = 0;
    }
    // 6. Fading.
    if (settings.halfLifeMs > 0) {
      const f = Math.pow(0.5, Math.max(0, bar.timestamp - prev.timestamp) / settings.halfLifeMs);
      for (let r = 0; r < rows; r++) {
        if (long[r] === 0 && short[r] === 0) continue;
        totals.faded += (long[r] + short[r]) * (1 - f);
        long[r] *= f;
        short[r] *= f;
      }
    }
    const delta = Number.isFinite(oi[i]) && Number.isFinite(oi[i - 1]) ? oi[i] - oi[i - 1] : 0;
    if (delta > 0) {
      // 1-3. New positions at this bar's price.
      const entry = settings.entry === 'close' ? bar.close : (bar.high + bar.low + bar.close) / 3;
      const notional = delta * entry;
      let longShare = 0.5;
      if (settings.split === 'taker' && typeof bar.takerBuyVolume === 'number' && Number.isFinite(bar.takerBuyVolume) && typeof bar.volume === 'number' && bar.volume > 0) {
        longShare = Math.min(1, Math.max(0, bar.takerBuyVolume / bar.volume));
      }
      for (const tier of tiers) {
        const longUsd = notional * longShare * tier.weight;
        const shortUsd = notional * (1 - longShare) * tier.weight;
        const longAt = longLiqPrice(entry, tier);
        const shortAt = shortLiqPrice(entry, tier);
        if (longAt < bar.close && longAt > 0) {
          long[rowOf(longAt)] += longUsd;
          totals.opened += longUsd;
        } else totals.unplaced += longUsd;
        if (shortAt > bar.close) {
          short[rowOf(shortAt)] += shortUsd;
          totals.opened += shortUsd;
        } else totals.unplaced += shortUsd;
      }
    } else if (delta < 0 && oi[i - 1] > 0) {
      // 5. Positions closed: the same share of every bucket, after what this bar's liquidations explain.
      const closedUnits = -delta - sweptUnits;
      if (closedUnits > 0) {
        const f = Math.max(0, 1 - closedUnits / oi[i - 1]);
        for (let r = 0; r < rows; r++) {
          if (long[r] === 0 && short[r] === 0) continue;
          totals.closed += (long[r] + short[r]) * (1 - f);
          long[r] *= f;
          short[r] *= f;
        }
      }
    }
    const c = i - start;
    closes[c] = bar.close;
    const base = c * rows;
    for (let r = 0; r < rows; r++) {
      const v = long[r] + short[r];
      if (v === 0) continue;
      heat[base + r] = v;
      if (v > max) max = v;
    }
  }
  return { start, cols, rows, priceMin, step, heat, max, closes, liveLong: long, liveShort: short, totals };
}

/** Open buckets under this share of the largest are not drawn as bands. */
export const LIQ_BAND_MIN_SHARE = 0.1;

/**
 * What the "Bands and profile" style draws (the display of the TradingView liquidation-level scripts
 * such as HansaTrades' and BigBeluga's): only the buckets still open after the last bar, each from the bar its
 * unbroken run began on to the last bar, at the size it holds now. The hover and the colour scale read it too, so
 * what is drawn and what is read agree. `max` is the largest open bucket. Buckets under `minShare` of it are left
 * out of the bands (they are noise at this scale); the profile still shows them.
 */

export function liqBandField(field: LiqField, minShare = LIQ_BAND_MIN_SHARE): LiqField {
  const { rows, cols, heat, liveLong, liveShort } = field;
  const bands = new Float32Array(cols * rows);
  const last = cols - 1;
  let largest = 0;
  for (let r = 0; r < rows; r++) largest = Math.max(largest, liveLong[r] + liveShort[r]);
  let max = 0;
  for (let r = 0; r < rows; r++) {
    const open = liveLong[r] + liveShort[r];
    if (!(open > 0) || open < minShare * largest) continue;
    let from = last;
    while (from > 0 && heat[(from - 1) * rows + r] > 0) from--;
    for (let c = from; c <= last; c++) bands[c * rows + r] = open;
    if (open > max) max = open;
  }
  return { ...field, heat: bands, max };
}

export interface LiqValue {
  usd: number;
  /** Middle of the bucket the value was read from. */
  price: number;
  side: 'long' | 'short';
}

/**
 * The heat at a bar and a price: the largest bucket within `reach` (in price) of it, so a pointer a pixel off a thin
 * level still reads it. Null outside the field or where there is none.
 */
export function liqValueAt(field: LiqField, barIndex: number, price: number, reach = 0): LiqValue | null {
  const c = Math.round(barIndex) - field.start;
  if (c < 0 || c >= field.cols || !Number.isFinite(price)) return null;
  const at = (price - field.priceMin) / field.step;
  const span = Math.max(0, reach) / field.step;
  const r0 = Math.max(0, Math.floor(at - span));
  const r1 = Math.min(field.rows - 1, Math.floor(at + span));
  let best = -1;
  let usd = 0;
  for (let r = r0; r <= r1; r++) {
    const v = field.heat[c * field.rows + r];
    if (v > usd) {
      usd = v;
      best = r;
    }
  }
  if (best < 0) return null;
  const mid = field.priceMin + (best + 0.5) * field.step;
  return { usd, price: mid, side: mid < field.closes[c] ? 'long' : 'short' };
}

export interface LiqCluster {
  /** Middle of the hottest bucket of the cluster. */
  price: number;
  /** USD of the buckets taken together. */
  usd: number;
  side: 'long' | 'short';
}

/**
 * The `count` largest clusters still alive after the last bar. A cluster is the hottest bucket with its neighbours
 * within `spread` rows; two clusters are at least `2 * spread + 1` rows apart. With `near`, only the clusters whose
 * hottest bucket lies within that share of that price (0.15 = 15 %).
 */
export function liqClusters(field: LiqField, count: number, spread = 2, near?: { price: number; share: number }): LiqCluster[] {
  const { rows, liveLong, liveShort } = field;
  if (count <= 0) return [];
  const live = new Float64Array(rows);
  const order: number[] = [];
  for (let r = 0; r < rows; r++) {
    live[r] = liveLong[r] + liveShort[r];
    if (live[r] <= 0) continue;
    if (near && Math.abs(field.priceMin + (r + 0.5) * field.step - near.price) > near.share * near.price) continue;
    order.push(r);
  }
  order.sort((a, b) => live[b] - live[a]);
  const taken = new Uint8Array(rows);
  const out: LiqCluster[] = [];
  for (const r of order) {
    if (taken[r]) continue;
    let usd = 0;
    let longUsd = 0;
    for (let k = Math.max(0, r - spread); k <= Math.min(rows - 1, r + spread); k++) {
      if (taken[k]) continue;
      usd += live[k];
      longUsd += liveLong[k];
    }
    for (let k = Math.max(0, r - 2 * spread); k <= Math.min(rows - 1, r + 2 * spread); k++) taken[k] = 1;
    out.push({ price: field.priceMin + (r + 0.5) * field.step, usd, side: longUsd * 2 >= usd ? 'long' : 'short' });
  }
  out.sort((a, b) => b.usd - a.usd);
  return out.slice(0, count);
}

/**
 * Coinglass's colour scale: dark purple for the faintest heat through blue and teal to green and yellow for the
 * largest clusters (the "viridis" map). `level` runs from 0 to 1; the faint end is also the most see-through, so
 * the chart stays readable under it.
 */
const SCALE_STOPS: Array<[number, number, number, number]> = [
  [0, 68, 1, 84],
  [0.25, 59, 82, 139],
  [0.5, 33, 145, 140],
  [0.75, 94, 201, 98],
  [1, 253, 231, 37],
];

export function liqColor(level: number): [number, number, number, number] {
  const t = Math.min(1, Math.max(0, level));
  let i = 0;
  while (i + 2 < SCALE_STOPS.length && t > SCALE_STOPS[i + 1][0]) i++;
  const a = SCALE_STOPS[i];
  const b = SCALE_STOPS[i + 1];
  const f = (t - a[0]) / (b[0] - a[0]);
  const mix = (x: number, y: number) => Math.round(x + (y - x) * f);
  return [mix(a[1], b[1]), mix(a[2], b[2]), mix(a[3], b[3]), 0.25 + 0.7 * Math.sqrt(t)];
}

/** Where a cell of `usd` sits on the scale whose top is `max`: the square root spreads the small clusters out, as the eye would not tell them apart on a straight scale. */
export function liqLevel(usd: number, max: number): number {
  return max > 0 && usd > 0 ? Math.sqrt(Math.min(1, usd / max)) : 0;
}

/** "$12.4M", "$850K", "$1.25B": a size the way Coinglass prints it. */
export function formatUsdCompact(usd: number): string {
  const abs = Math.abs(usd);
  const cut = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
  if (abs >= 1e9) return `$${cut(usd / 1e9)}B`;
  if (abs >= 1e6) return `$${cut(usd / 1e6)}M`;
  if (abs >= 1e3) return `$${cut(usd / 1e3)}K`;
  return `$${usd.toFixed(0)}`;
}

/** "30d", "2d 4h", "3h 20m", "12m": how much time a span covers. */
export function formatSpan(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return d >= 10 || h % 24 === 0 ? `${Math.round(h / 24)}d` : `${d}d ${h % 24}h`;
}