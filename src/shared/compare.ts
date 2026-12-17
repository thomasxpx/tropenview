/**
 * Compare / Add symbol and the US recessions: where another series lands on a chart's own bars.
 *
 * Erasable TypeScript without imports or globals of a browser: the app and the unit tests (node --test) run this
 * very file.
 */

interface TimedClose {
  timestamp: number;
  close: number;
}

/**
 * Another symbol's closes on the chart's own bars: TradingView's Overlay study without "Allow extend time scale",
 * so the time scale stays the main symbol's. A chart bar takes the other symbol's bar that shares at least half of
 * its span, which is the bar that opens within half a bar of it: the same bar where both markets are on one grid,
 * the one that overlaps most where they are not (a stock's days open at New York's midnight, a coin's at UTC's);
 * of two bars half a bar away (a stock's hours open at half past) the later one. No such bar, no point (NaN): the
 * line runs straight across the other market's weekend.
 *
 * `times` are the chart bars' open times in ms, ascending; `other` is ascending too; `spanMs` is one bar.
 */
export function alignCloses(times: number[], other: TimedClose[] | undefined, spanMs: number): number[] {
  const out = new Array<number>(times.length).fill(NaN);
  if (!other || other.length === 0) return out;
  const half = spanMs / 2;
  let j = 0;
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    while (j + 1 < other.length && other[j + 1].timestamp <= t + half) j++;
    const o = other[j];
    if (o.timestamp <= t + half && o.timestamp >= t - half) out[i] = o.close;
  }
  return out;
}

/** A recession as [first day, last day] in ms UTC; the end is null while it runs. */
export type RecessionPeriod = [number, number | null];

const DAY_MS = 86_400_000;

function periodEnd(p: RecessionPeriod): number {
  return p[1] === null ? Infinity : p[1] + DAY_MS;
}

/**
 * 1 for the bars to shade, NaN for the others. A bar is shaded when at least half of it, or half a month of it,
 * lies in a recession: every bar of a recession on any interval up to a month, and a quarter or a year that holds
 * two months of one (2020), while the week or the day before a recession's first month stays clear although its
 * weekend reaches into it.
 *
 * A bar stands for [its open, its open + spanMs); a bar of months (`months` per bar, 0 for the other intervals)
 * for its calendar months, wherever in the first of them its first session falls.
 */
export function recessionMarks(times: number[], periods: RecessionPeriod[] | undefined, spanMs: number, months = 0): number[] {
  const out = new Array<number>(times.length).fill(NaN);
  if (!periods || periods.length === 0) return out;
  let p = 0;
  for (let i = 0; i < times.length; i++) {
    let start = times[i];
    let end = start + spanMs;
    if (months > 0) {
      const d = new Date(start);
      const block = Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / months) * months;
      start = Date.UTC(Math.floor(block / 12), block % 12, 1);
      end = Date.UTC(Math.floor((block + months) / 12), (block + months) % 12, 1);
    }
    while (p < periods.length && periodEnd(periods[p]) <= start) p++;
    // A long bar can hold two recessions (1980 and 1981 on a bar of five years): their days add up.
    let overlap = 0;
    for (let q = p; q < periods.length && periods[q][0] < end; q++) overlap += Math.min(end, periodEnd(periods[q])) - Math.max(start, periods[q][0]);
    if (overlap > 0 && overlap >= Math.min((end - start) / 2, 15 * DAY_MS)) out[i] = 1;
  }
  return out;
}
