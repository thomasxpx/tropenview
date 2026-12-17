/**
 * Open interest series: the small rules shared by the box service (which records Hyperliquid's and fetches OKX's)
 * and the app (which reads Binance's and Bybit's itself). No DOM, explicit `.ts` imports only.
 */

/** Open interest in contracts (base coin) at an instant, oldest first. */
export type OiRow = [time: number, oi: number];

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

/** The periods a series is kept in. The exchanges offer more; these serve every chart from 5 minutes up. */
export const OI_PERIODS = [5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR] as const;

/**
 * The period of the open interest a chart of `intervalMs` bars reads: the coarsest that still gives every bar a
 * sample. Charts of an hour and more all read the hourly series (one download serves them all), 5, 15 and 30 minute
 * charts their own; below 5 minutes there is none (null), the heatmap is not built for those.
 */
export function oiPeriodFor(intervalMs: number): number | null {
  if (!(intervalMs >= 5 * MINUTE)) return null;
  if (intervalMs >= HOUR) return HOUR;
  if (intervalMs >= 30 * MINUTE) return 30 * MINUTE;
  if (intervalMs >= 15 * MINUTE) return 15 * MINUTE;
  return 5 * MINUTE;
}

/** Hyperliquid is recorded by the box every 5 minutes, on the clock. */
export const HL_RECORD_MS = 5 * MINUTE;

/** A Hyperliquid perp as the service names it: "BTC", "kPEPE", or "xyz:AAPL" on a builder dex. */
export function isHlCoin(coin: unknown): coin is string {
  return typeof coin === 'string' && /^(?:[A-Za-z0-9]{1,12}:)?[A-Za-z0-9]{1,24}$/.test(coin);
}

export function hlDexOf(coin: string): string {
  const colon = coin.indexOf(':');
  return colon >= 0 ? coin.slice(0, colon) : '';
}

/** An OKX perpetual: "BTC-USDT-SWAP". */
export function isOkxSwap(instId: unknown): instId is string {
  return typeof instId === 'string' && /^[A-Z0-9]{1,16}-[A-Z]{2,6}-SWAP$/.test(instId);
}

/** Two runs of rows as one: by time, the later run's value where both have the instant. */
export function mergeOi(a: OiRow[], b: OiRow[]): OiRow[] {
  if (b.length === 0) return a;
  if (a.length === 0) return b.slice().sort((x, y) => x[0] - y[0]);
  // The usual case: `b` continues `a`.
  if (b[0][0] > a[a.length - 1][0] && b.every((row, i) => i === 0 || row[0] > b[i - 1][0])) return a.concat(b);
  const byTime = new Map<number, number>();
  for (const [t, v] of a) byTime.set(t, v);
  for (const [t, v] of b) byTime.set(t, v);
  return [...byTime].sort((x, y) => x[0] - y[0]);
}

/**
 * A series at a coarser period: of every stretch (T − period, T] the last sample, with its own time. Samples on the
 * clock keep the one at T; where the recorder missed it, the one before stands in.
 */
export function coarsenOi<T extends [number, ...number[]]>(rows: T[], period: number): T[] {
  const out: T[] = [];
  let bucket = NaN;
  for (const row of rows) {
    const b = Math.ceil(row[0] / period);
    if (b === bucket) out[out.length - 1] = row;
    else {
      out.push(row);
      bucket = b;
    }
  }
  return out;
}

/** Recorded samples are kept as they come for 60 days, one an hour after that, and two years at most. */
const OI_KEEP_FINE_MS = 60 * DAY;
const OI_KEEP_MS = 730 * DAY;

export function thinOi<T extends [number, ...number[]]>(rows: T[], now: number): T[] {
  const out: T[] = [];
  let hour = NaN;
  for (const row of rows) {
    const age = now - row[0];
    if (age > OI_KEEP_MS) continue;
    if (age <= OI_KEEP_FINE_MS) {
      out.push(row);
      continue;
    }
    const h = Math.ceil(row[0] / HOUR);
    if (h === hour) out[out.length - 1] = row;
    else {
      out.push(row);
      hour = h;
    }
  }
  return out;
}

/** One recorded sample per line: `time,open interest,mark price`. Lines that are not that are skipped. */
export function parseOiLines(text: string): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const parts = line.split(',');
    const t = Number(parts[0]);
    const oi = Number(parts[1]);
    const px = Number(parts[2]);
    if (!Number.isFinite(t) || !Number.isFinite(oi) || t <= 0 || oi < 0) continue;
    if (out.length && t <= out[out.length - 1][0]) continue;
    out.push([t, oi, Number.isFinite(px) ? px : 0]);
  }
  return out;
}

export function formatOiLine(row: [number, number, number]): string {
  return `${row[0]},${row[1]},${row[2]}\n`;
}

/**
 * When a series whose last sample is at `last` may be asked for again: once a new sample is due (a period later,
 * plus the time the exchange takes to publish it), and never sooner than a couple of minutes after the last try.
 */
export function oiDueAt(last: number, period: number, triedAt: number): number {
  return Math.max(last + period + 90_000, triedAt + Math.max(2 * MINUTE, Math.min(period / 2, 10 * MINUTE)));
}
