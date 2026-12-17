/**
 * The arithmetic of TradingView's forecasting tools, apart from the drawing (ref/tv/code/kit/drawings/src/
 * linetoolprediction.js, linetoolbarspattern.js, linetoolghostfeed.js): unit tested in tests/drawings.
 */

/** TimeSpanFormatter (module 86800): days, hours, minutes and seconds, the parts that are zero left out. */
export function timeSpan(seconds: number): string {
  const negative = seconds < 0;
  let rest = Math.abs(seconds);
  const d = Math.floor(rest / 86400);
  rest -= d * 86400;
  const h = Math.floor(rest / 3600);
  rest -= h * 3600;
  const m = Math.floor(rest / 60);
  rest -= m * 60;
  let out = '';
  if (d) out += `${d}d `;
  if (h) out += `${h}h `;
  if (m) out += `${m}m `;
  if (rest) out += `${rest}s `;
  return (negative ? '-' : '') + out.trim();
}
/** recalculateStateByData: 0 waiting, 1 success, 2 failure, read on the bar of the target alone. */
export function forecastStatus(bars: ReadonlyArray<{ high: number; low: number }>, index: number, target: number, up: boolean): 0 | 1 | 2 {
  const bar = bars[index];
  if (!bar) return 0;
  if (up ? bar.high >= target : bar.low <= target) return 1;
  return index !== bars.length - 1 ? 2 : 0;
}

/** A copied bar: open, high, low, close. */
export type PBar = [number, number, number, number];
export const O = 0;
export const H = 1;
export const L = 2;
export const C = 3;
/** The modes of TradingView's select: HL bars, Line - close, OC bars, Line - open, Line - high, Line - low, Line - HL/2. */
const FIRST = [H, C, O, O, H, L, -1];
const LAST = [L, C, C, O, H, L, -1];

/** The pattern as drawn: `_mirror` turns its prices around the middle of its range, `_flip` reverses its order. */
export function shownPattern(pattern: PBar[], mirrored: boolean, flipped: boolean): PBar[] {
  let out = pattern;
  if (mirrored && out.length > 0) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const b of out) {
      lo = Math.min(lo, b[L], b[H]);
      hi = Math.max(hi, b[L], b[H]);
    }
    if (lo < hi) {
      const mid = (lo + hi) / 2;
      out = out.map((b) => b.map((v) => mid - (v - mid)) as PBar);
    }
  }
  if (flipped) out = [...out].reverse();
  return out;
}

export function patternEnds(pattern: PBar[], mode: number, flipped: boolean): [number, number] {
  const first = pattern[0];
  const last = pattern[pattern.length - 1];
  if (mode === 6) return [(first[H] + first[L]) / 2, (last[H] + last[L]) / 2];
  return [first[(flipped ? LAST : FIRST)[mode] ?? H], last[(flipped ? FIRST : LAST)[mode] ?? L]];
}

/** One random number per (seed, segment, bar, draw), the same on every paint. */
function rnd(seed: number, a: number, b: number, c: number): number {
  let t = (seed ^ Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca6b) ^ Math.imul(c + 1, 0xc2b2ae35)) >>> 0;
  t = (t + 0x6d2b79f5) >>> 0;
  let r = Math.imul(t ^ (t >>> 15), 1 | t);
  r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
  return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
}

interface GhostBar {
  o: number;
  h: number;
  l: number;
  c: number;
}

/** `_createBar`: a bar around its place on the line, `averageHL` minticks high give or take the variance. */
export function ghostBar(seed: number, segment: number, at: number, averageHL: number, variance: number, base: number): GhostBar {
  const t = variance / 100;
  const centre = averageHL * (1 - 2 * rnd(seed, segment, at, 0)) * t;
  const range = averageHL * (1 + (0.5 - rnd(seed, segment, at, 1)) * t);
  const low = centre - range / 2;
  const high = low + range;
  return { o: (low + rnd(seed, segment, at, 2) * range) / base, h: high / base, l: low / base, c: (low + rnd(seed, segment, at, 3) * range) / base };
}

/** TradingView's width of a candle body for a bar spacing (alignedCandlestickWidth, module 497504). */
export function candleWidth(spacing: number): number {
  if (spacing >= 2.5 && spacing <= 4) return 3;
  const k = 1 - (0.2 * Math.atan(Math.max(4, spacing) - 4)) / (0.5 * Math.PI);
  return Math.max(1, Math.min(Math.floor(spacing * k), Math.floor(spacing)));
}

