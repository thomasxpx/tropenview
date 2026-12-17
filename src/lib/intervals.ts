/**
 * Chart intervals, TradingView style.
 *
 * An interval is "<n><unit>" with unit s, m, h, d, w or M ("15m", "4h", "1d",
 * "3M"). The menu lists TradingView's own set; anything else can be added as a
 * custom interval. Exchanges only serve some of them natively: the rest is
 * built by resampling a shorter native interval (see services/market.ts).
 */

export type IntervalGroup = 'Ticks' | 'Seconds' | 'Minutes' | 'Hours' | 'Days' | 'Ranges';
type IntervalUnit = 's' | 'm' | 'h' | 'd' | 'w' | 'M';

interface IntervalDef {
  /** Canonical value ("15m", "1h", "1d", "1M"). */
  value: string;
  /** Long name for menus ("15 minutes"). */
  label: string;
  /** Toolbar label ("15m", "D"). */
  short: string;
  /** Legend label, TradingView style ("15", "1h", "1D"). */
  legend: string;
  group: IntervalGroup;
  ms: number;
  span: number;
  unit: IntervalUnit;
}

const SEC = 1000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const UNIT_MS: Record<IntervalUnit, number> = { s: SEC, m: MIN, h: HOUR, d: DAY, w: 7 * DAY, M: 30 * DAY };
const UNIT_NAME: Record<IntervalUnit, string> = { s: 'second', m: 'minute', h: 'hour', d: 'day', w: 'week', M: 'month' };
const UNIT_GROUP: Record<IntervalUnit, IntervalGroup> = { s: 'Seconds', m: 'Minutes', h: 'Hours', d: 'Days', w: 'Days', M: 'Days' };

/** Splits "15m" into its number and unit; null when it is not an interval. */
export function parseInterval(raw: string | null | undefined): { span: number; unit: IntervalUnit } | null {
  if (!raw) return null;
  const m = /^(\d{1,4})([smhdwDWM])$/.exec(raw.trim());
  if (!m) return null;
  const span = parseInt(m[1], 10);
  if (!(span > 0)) return null;
  const unit = (m[2] === 'D' ? 'd' : m[2] === 'W' ? 'w' : m[2]) as IntervalUnit;
  return { span, unit };
}

/** Accepts legacy spellings ("1D", "1W") and returns the canonical value. */
export function normalizeInterval(raw: string | null | undefined): string {
  const p = parseInterval(raw);
  if (!p) return '15m';
  // 60m is 1h, 24h is 1d, 7d is 1w: one name per duration.
  if (p.unit === 'm' && p.span % 60 === 0) return `${p.span / 60}h`;
  if (p.unit === 's' && p.span % 60 === 0) return `${p.span / 60}m`;
  return `${p.span}${p.unit}`;
}

const DEF_CACHE = new Map<string, IntervalDef>();

export function intervalDef(value: string): IntervalDef {
  const v = normalizeInterval(value);
  const cached = DEF_CACHE.get(v);
  if (cached) return cached;
  const { span, unit } = parseInterval(v)!;
  const name = UNIT_NAME[unit];
  let short: string;
  let legend: string;
  if (unit === 's') {
    short = `${span}s`;
    legend = `${span}S`;
  } else if (unit === 'm') {
    short = `${span}m`;
    legend = String(span);
  } else if (unit === 'h') {
    short = `${span}h`;
    legend = `${span}h`;
  } else {
    const letter = unit === 'd' ? 'D' : unit === 'w' ? 'W' : 'M';
    short = span === 1 ? letter : `${span}${letter}`;
    legend = `${span}${letter}`;
  }
  const def: IntervalDef = {
    value: v,
    label: `${span} ${name}${span === 1 ? '' : 's'}`,
    short,
    legend,
    group: UNIT_GROUP[unit],
    ms: span * UNIT_MS[unit],
    span,
    unit,
  };
  DEF_CACHE.set(v, def);
  return def;
}

export function intervalMs(value: string): number {
  return intervalDef(value).ms;
}

export function isIntraday(value: string): boolean {
  return intervalMs(value) < DAY;
}

/** One row of the interval menu; `value` is null for rows OpenView cannot draw (ticks, ranges). */
interface IntervalMenuItem {
  label: string;
  value: string | null;
}

/** TradingView's interval menu, section by section. */
export const INTERVAL_MENU: Array<{ group: IntervalGroup; items: IntervalMenuItem[] }> = [
  {
    group: 'Ticks',
    items: ['1 tick', '10 ticks', '100 ticks', '1000 ticks'].map((label) => ({ label, value: null })),
  },
  { group: 'Seconds', items: ['1s', '5s', '10s', '15s', '30s', '45s'].map((v) => ({ label: intervalDef(v).label, value: v })) },
  {
    group: 'Minutes',
    items: ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m'].map((v) => ({ label: intervalDef(v).label, value: v })),
  },
  { group: 'Hours', items: ['1h', '2h', '3h', '4h'].map((v) => ({ label: intervalDef(v).label, value: v })) },
  { group: 'Days', items: ['1d', '1w', '1M', '3M', '6M', '12M'].map((v) => ({ label: intervalDef(v).label, value: v })) },
  {
    group: 'Ranges',
    items: ['1 range', '10 ranges', '100 ranges', '1000 ranges'].map((label) => ({ label, value: null })),
  },
];

/** Sort key: by duration. */
export function compareIntervals(a: string, b: string): number {
  return intervalMs(a) - intervalMs(b);
}

/**
 * What the user typed on the chart, TradingView style: "15" is 15 minutes, "90"
 * is 90 minutes, "2h", "1D", "3W", "1M", "30S". Null when it is not an interval.
 */
export function parseTypedInterval(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  if (/^\d{1,4}$/.test(t)) return normalizeInterval(`${parseInt(t, 10)}m`);
  const m = /^(\d{0,4})\s*([smhdwSMHDW])$/.exec(t);
  if (!m) return null;
  const span = m[1] ? parseInt(m[1], 10) : 1;
  if (!(span > 0)) return null;
  const letter = m[2];
  // TradingView: S seconds, H hours, D days, W weeks, M months; lower-case m is minutes here.
  const unit: IntervalUnit =
    letter === 's' || letter === 'S' ? 's' : letter === 'm' ? 'm' : letter === 'M' ? 'M' : (letter.toLowerCase() as IntervalUnit);
  return normalizeInterval(`${span}${unit}`);
}

/** Closest interval from `allowed` (by duration), preferring the next longer one on ties. */
export function nearestInterval(value: string, allowed: string[]): string {
  if (allowed.includes(value)) return value;
  const target = intervalMs(value);
  let best = allowed[0] ?? '15m';
  let bestDiff = Infinity;
  for (const a of allowed) {
    const diff = Math.abs(Math.log(intervalMs(a) / target));
    if (diff < bestDiff - 1e-9 || (Math.abs(diff - bestDiff) < 1e-9 && intervalMs(a) > intervalMs(best))) {
      best = a;
      bestDiff = diff;
    }
  }
  return best;
}

/** Start of the bucket that `ts` falls into for `interval` (UTC-aligned, weeks from Monday, calendar months). */
export function bucketStart(ts: number, interval: string): number {
  const { span, unit, ms } = intervalDef(interval);
  if (unit === 'M') {
    const d = new Date(ts);
    const index = d.getUTCFullYear() * 12 + d.getUTCMonth();
    const start = index - (index % span);
    return Date.UTC(Math.floor(start / 12), start % 12, 1);
  }
  if (unit === 'w') {
    // 1970-01-05 was a Monday.
    const origin = 4 * DAY;
    return ts - ((((ts - origin) % ms) + ms) % ms);
  }
  return ts - (((ts % ms) + ms) % ms);
}

export interface RangePreset {
  id: string;
  label: string;
  title: string;
  /** Interval TradingView switches to for this range. */
  interval: string;
  /** Range length in ms; null = year to date / all data. */
  spanMs: number | null;
}

export const RANGE_PRESETS: RangePreset[] = [
  { id: '1D', label: '1D', title: '1 day in 1 minute intervals', interval: '1m', spanMs: DAY },
  { id: '5D', label: '5D', title: '5 days in 5 minute intervals', interval: '5m', spanMs: 5 * DAY },
  { id: '1M', label: '1M', title: '1 month in 30 minute intervals', interval: '30m', spanMs: 30 * DAY },
  { id: '3M', label: '3M', title: '3 months in 1 hour intervals', interval: '1h', spanMs: 91 * DAY },
  { id: '6M', label: '6M', title: '6 months in 2 hour intervals', interval: '2h', spanMs: 182 * DAY },
  { id: 'YTD', label: 'YTD', title: 'Year to day in 1 day intervals', interval: '1d', spanMs: null },
  { id: '1Y', label: '1Y', title: '1 year in 1 day intervals', interval: '1d', spanMs: 365 * DAY },
  { id: '5Y', label: '5Y', title: '5 years in 1 week intervals', interval: '1w', spanMs: 5 * 365 * DAY },
  { id: 'ALL', label: 'All', title: 'All data in 1 month intervals', interval: '1M', spanMs: null },
];

export function rangePreset(id: string): RangePreset | undefined {
  return RANGE_PRESETS.find((r) => r.id === id);
}

/** Start timestamp of a preset relative to `now` (null = from the first bar). */
export function rangeStart(preset: RangePreset, now: number, utc: boolean): number | null {
  if (preset.spanMs !== null) return now - preset.spanMs;
  if (preset.id === 'YTD') {
    const d = new Date(now);
    return utc ? Date.UTC(d.getUTCFullYear(), 0, 1) : new Date(d.getFullYear(), 0, 1).getTime();
  }
  return null;
}
