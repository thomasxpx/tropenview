/**
 * From candle updates to prices.
 *
 * Every socket source is watched through its 1 minute candle stream: one message a second or so per symbol, the
 * close is the last trade (what the chart shows), and the candle's high and low tell of a wick between two
 * messages. A new high or low of the candle is fed as a price of its own before the close, so a spike through an
 * alert's level and back is not missed.
 */

export interface Candle {
  /** Open time, ms. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

/**
 * The prices one candle update adds, in the order they are taken to have traded.
 *
 * - the first candle seen of a symbol gives only its close: its high and low may be older than the watch;
 * - an update of the candle seen before gives its new high and / or new low, then the close;
 * - a newer candle gives open, both extremes and close (low first in a rising candle, high first in a falling one,
 *   the usual reading of a bar).
 */
export function candleTicks(prev: Candle | undefined, next: Candle): number[] {
  if (![next.t, next.o, next.h, next.l, next.c].every((v) => typeof v === 'number' && isFinite(v))) return [];
  if (!prev) return [next.c];
  if (next.t < prev.t) return [];
  let path: number[];
  if (next.t > prev.t) {
    path = next.c >= next.o ? [next.o, next.l, next.h, next.c] : [next.o, next.h, next.l, next.c];
  } else {
    const high = next.h > prev.h ? next.h : null;
    const low = next.l < prev.l ? next.l : null;
    if (high !== null && low !== null) path = next.c >= prev.c ? [low, high, next.c] : [high, low, next.c];
    else if (high !== null) path = [high, next.c];
    else if (low !== null) path = [low, next.c];
    else path = [next.c];
  }
  // A price repeated in a row says nothing new; the close always goes out (time passes even when the price stays).
  const out: number[] = [];
  let last = prev.c;
  for (const p of path) {
    if (p !== last) out.push(p);
    last = p;
  }
  if (out.length === 0) out.push(next.c);
  return out;
}

/** The time a price of this candle is stamped with: now, kept inside the candle's own minute. */
export function tickTime(candle: Candle, now: number, spanMs = 60_000): number {
  return Math.min(Math.max(now, candle.t), candle.t + spanMs - 1);
}
