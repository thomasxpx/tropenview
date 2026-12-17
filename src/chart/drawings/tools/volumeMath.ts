/**
 * The arithmetic of TradingView's two volume line tools. Their studies run on TradingView's servers
 * (AnchoredVWAP@tv-basicstudies, VbPAnchored@tv-basicstudies), so the rules here are read from its answers
 * (ref/tv/code/tools/22_volume_tools_probe.mjs) and hold them exactly: tests/drawings/volume.test.ts.
 */

export interface VBar {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** The `source` input of the VWAP, in its order: open, high, low, close, hl2, hlc3, ohlc4. */
function sourcePrice(b: VBar, source: number): number {
  switch (source) {
    case 0:
      return b.open;
    case 1:
      return b.high;
    case 2:
      return b.low;
    case 3:
      return b.close;
    case 4:
      return (b.high + b.low) / 2;
    case 6:
      return (b.open + b.high + b.low + b.close) / 4;
    default:
      return (b.high + b.low + b.close) / 3;
  }
}

interface VwapOpts {
  source: number;
  /** Bands a percentage of the VWAP away instead of standard deviations. */
  percent: boolean;
  bands: Array<{ on: boolean; mult: number }>;
}

export interface VwapRow {
  time: number;
  vwap: number;
  /** Per band; NaN for a band that is not calculated. */
  upper: number[];
  lower: number[];
}

/** The index of the bar a time falls in: the last bar that starts at or before it (the first bar for an older time). */
export function barIndexAt(bars: ReadonlyArray<{ timestamp: number }>, time: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].timestamp <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * The volume weighted average price from the bar of `start` on, and its bands: the volume weighted standard deviation
 * of the source around it (or a percentage of it) times each band's multiplier.
 */
export function anchoredVwap(bars: ReadonlyArray<VBar>, start: number, o: VwapOpts): VwapRow[] {
  const out: VwapRow[] = [];
  const first = barIndexAt(bars, start);
  if (first < 0) return out;
  let pv = 0;
  let v = 0;
  let pv2 = 0;
  for (let i = first; i < bars.length; i++) {
    const b = bars[i];
    const src = sourcePrice(b, o.source);
    const vol = b.volume || 0;
    pv += src * vol;
    v += vol;
    pv2 += src * src * vol;
    const vwap = v > 0 ? pv / v : NaN;
    const basis = o.percent ? vwap * 0.01 : Math.sqrt(Math.max(0, pv2 / v - vwap * vwap));
    out.push({
      time: b.timestamp,
      vwap,
      upper: o.bands.map((band) => (band.on ? vwap + basis * band.mult : NaN)),
      lower: o.bands.map((band) => (band.on ? vwap - basis * band.mult : NaN)),
    });
  }
  return out;
}

/**
 * The intervals a volume profile is built from, shortest first, with their minutes. TradingView takes the first that
 * leaves fewer than 5000 bars in the profile's range, whatever the chart's own interval (measured: 4553 one minute bars
 * are used, 12052 are not and neither are their 4018 three minute bars: five minutes; 7223 five minute bars: fifteen).
 */
const PROFILE_INTERVALS: Array<[string, number]> = [
  ['1m', 1],
  ['5m', 5],
  ['15m', 15],
  ['30m', 30],
  ['1h', 60],
  ['4h', 240],
  ['1d', 1440],
];
const PROFILE_MAX_BARS = 5000;

/** The interval for a range of `minutes` of trading, among those `usable`; null when none fits. */
export function profileInterval(minutes: number, usable: (interval: string) => boolean = () => true): string | null {
  for (const [interval, span] of PROFILE_INTERVALS) {
    if (minutes / span < PROFILE_MAX_BARS && usable(interval)) return interval;
  }
  return null;
}

interface ProfileOpts {
  /** Rows of `rows` ticks each instead of `rows` rows. */
  ticksPerRow: boolean;
  rows: number;
  /** The symbol's minimum price step. */
  tick: number;
  /** Per cent of the volume the value area holds. */
  vaVolume: number;
}

interface ProfileLayout {
  base: number;
  step: number;
  count: number;
}

/** More rows than this are not drawn. */
const PROFILE_MAX_ROWS = 6000;

/**
 * The rows of a range. "Number Of Rows": that many from the low up, each the range's share rounded up to the tick.
 * "Ticks Per Row": rows of that many ticks on the multiples of their size.
 */
export function profileLayout(low: number, high: number, o: ProfileOpts): ProfileLayout | null {
  if (!Number.isFinite(low) || !Number.isFinite(high) || high < low || !(o.tick > 0)) return null;
  const rows = Math.max(1, Math.floor(o.rows));
  if (o.ticksPerRow) {
    const step = rows * o.tick;
    const first = Math.floor(low / step + 1e-9);
    const last = Math.floor(high / step + 1e-9);
    const count = last - first + 1;
    return count > PROFILE_MAX_ROWS ? null : { base: first * step, step, count };
  }
  if (rows > PROFILE_MAX_ROWS) return null;
  const step = Math.max(o.tick, Math.ceil((high - low) / rows / o.tick - 1e-7) * o.tick);
  return { base: low, step, count: rows };
}

/**
 * Whether each bar counts as up volume: its close over its open; a bar that closes where it opened goes by its close
 * against the close before it, and with the bar before it when that is level too.
 */
export function upBars(sub: ReadonlyArray<VBar>): boolean[] {
  const out: boolean[] = new Array(sub.length);
  let last = true;
  for (let i = 0; i < sub.length; i++) {
    const b = sub[i];
    let up: boolean = last;
    if (b.close > b.open) up = true;
    else if (b.close < b.open) up = false;
    else if (i > 0 && b.close > sub[i - 1].close) up = true;
    else if (i > 0 && b.close < sub[i - 1].close) up = false;
    out[i] = up;
    last = up;
  }
  return out;
}

/** A bar's volume, spread evenly from its low to its high over the rows it crosses. */
function addBar(up: Float64Array, down: Float64Array, layout: ProfileLayout, b: VBar, isUp: boolean): void {
  const vol = b.volume || 0;
  if (!(vol > 0)) return;
  const into = isUp ? up : down;
  const { base, step, count } = layout;
  const row = (price: number): number => Math.min(count - 1, Math.max(0, Math.floor((price - base) / step)));
  if (!(b.high > b.low)) {
    into[row(b.close)] += vol;
    return;
  }
  const from = row(b.low);
  const to = row(b.high);
  const span = b.high - b.low;
  for (let i = from; i <= to; i++) {
    const lo = Math.max(b.low, base + i * step);
    const hi = Math.min(b.high, base + (i + 1) * step);
    if (hi > lo) into[i] += (vol * (hi - lo)) / span;
  }
}

interface ProfileLevels {
  /** Index of the row with the most volume. */
  pocRow: number;
  /** First and last row of the value area. */
  vaFrom: number;
  vaTo: number;
  /** The middle of the POC's row, the top of the value area and its bottom. */
  poc: number;
  vah: number;
  val: number;
  total: number;
}

/**
 * Point of control and value area: from the busiest row, the larger of the rows next to the area above and below is
 * taken (the upper one when they are equal) for as long as the area stays within its share of the volume.
 */
export function profileLevels(up: ArrayLike<number>, down: ArrayLike<number>, layout: ProfileLayout, vaVolume: number): ProfileLevels {
  const n = layout.count;
  const at = (i: number): number => up[i] + down[i];
  let total = 0;
  let pocRow = 0;
  for (let i = 0; i < n; i++) {
    total += at(i);
    if (at(i) >= at(pocRow)) pocRow = i;
  }
  const target = (total * vaVolume) / 100;
  let vaFrom = pocRow;
  let vaTo = pocRow;
  let sum = at(pocRow);
  while (sum < target && (vaFrom > 0 || vaTo < n - 1)) {
    const above = vaTo < n - 1 ? at(vaTo + 1) : -1;
    const below = vaFrom > 0 ? at(vaFrom - 1) : -1;
    const takeAbove = above >= below;
    const pick = takeAbove ? above : below;
    if (sum + pick > target * (1 + 1e-12)) break;
    sum += pick;
    if (takeAbove) vaTo++;
    else vaFrom--;
  }
  return {
    pocRow,
    vaFrom,
    vaTo,
    poc: layout.base + (pocRow + 0.5) * layout.step,
    vah: layout.base + (vaTo + 1) * layout.step,
    val: layout.base + vaFrom * layout.step,
    total,
  };
}

export interface Profile extends ProfileLevels, ProfileLayout {
  /** Up and down volume per row, lowest row first. */
  up: Float64Array;
  down: Float64Array;
  /** The range's own low and high (the rows may reach past the high). */
  low: number;
  high: number;
}

/** The profile of bars (already those of the range), or null without a range or with too many rows. */
export function volumeProfile(sub: ReadonlyArray<VBar>, o: ProfileOpts, ups: boolean[] = upBars(sub), count = sub.length): Profile | null {
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < count; i++) {
    if (sub[i].low < low) low = sub[i].low;
    if (sub[i].high > high) high = sub[i].high;
  }
  const layout = profileLayout(low, high, o);
  if (!layout) return null;
  const up = new Float64Array(layout.count);
  const down = new Float64Array(layout.count);
  for (let i = 0; i < count; i++) addBar(up, down, layout, sub[i], ups[i]);
  return { ...layout, ...profileLevels(up, down, layout, o.vaVolume), up, down, low, high };
}

export interface DevelopingRow {
  time: number;
  poc: number;
  vah: number;
  val: number;
}

/**
 * The profile's levels as they stood at the close of each chart bar (`times`: the bars' start times, from the
 * profile's first bar on): the profile of the bars up to there, laid out over the range as it was then.
 */
export function developingLevels(times: ReadonlyArray<number>, sub: ReadonlyArray<VBar>, o: ProfileOpts): DevelopingRow[] {
  const out: DevelopingRow[] = [];
  const ups = upBars(sub);
  let low = Infinity;
  let high = -Infinity;
  let layout: ProfileLayout | null = null;
  let up = new Float64Array(0);
  let down = new Float64Array(0);
  let j = 0;
  let last: DevelopingRow | null = null;
  for (let k = 0; k < times.length; k++) {
    const end = k + 1 < times.length ? times[k + 1] : Infinity;
    const first = j;
    let grew = false;
    while (j < sub.length && sub[j].timestamp < end) {
      if (sub[j].low < low) {
        low = sub[j].low;
        grew = true;
      }
      if (sub[j].high > high) {
        high = sub[j].high;
        grew = true;
      }
      j++;
    }
    if (j > first) {
      if (grew || !layout) {
        // The range grew: its rows are others, and every bar so far is spread again.
        layout = profileLayout(low, high, o);
        if (layout) {
          up = new Float64Array(layout.count);
          down = new Float64Array(layout.count);
          for (let i = 0; i < j; i++) addBar(up, down, layout, sub[i], ups[i]);
        }
      } else {
        for (let i = first; i < j; i++) addBar(up, down, layout, sub[i], ups[i]);
      }
      if (layout) {
        const levels = profileLevels(up, down, layout, o.vaVolume);
        last = { time: times[k], poc: levels.poc, vah: levels.vah, val: levels.val };
      }
    }
    if (last) out.push({ ...last, time: times[k] });
  }
  return out;
}
