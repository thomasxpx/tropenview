import type { KLineBar } from '../../services/binance';
import { MarketData } from '../../services/market';

/**
 * Bars of an interval other than the chart's, for the drawings TradingView computes on its servers from them: a volume
 * profile is built from one minute bars (or the next interval that leaves fewer than 5000 in its range), an anchored
 * VWAP whose anchor is older than the chart's bars needs the bars from there.
 *
 * The history is asked for once, in pages back to the oldest time wanted; after that the series follows its live
 * stream on the source's socket, as the chart does, so a profile costs no request while the page is open.
 */

interface LowerBars {
  bars: ReadonlyArray<KLineBar>;
  state: 'loading' | 'ready' | 'error';
  /** Changes with every bar taken in. */
  version: number;
}

interface Entry {
  key: string;
  symbol: string;
  interval: string;
  bars: KLineBar[];
  /** The oldest time a drawing wants. */
  from: number;
  loading: boolean;
  /** Older bars can be asked for. */
  more: boolean;
  failedAt: number;
  failures: number;
  used: number;
  live: boolean;
  version: number;
}

/** Pages of 1000 bars a series may ask for: the 5000 bars of a profile and a margin. */
const MAX_PAGES = 7;
/** Series kept (each follows one live stream); the one unused the longest goes first. */
const MAX_SERIES = 8;
const RETRY_MS = 60_000;

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let told = false;

function tell(): void {
  if (told) return;
  told = true;
  // Once per frame however many bars came in.
  const run = (): void => {
    told = false;
    listeners.forEach((fn) => fn());
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 16);
}

/** Called when bars of any series arrived: the charts build their drawings again. */
export function onLowerBars(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const covered = (e: Entry, from: number): boolean => e.bars.length > 0 && (e.bars[0].timestamp <= from || !e.more);

function drop(e: Entry): void {
  entries.delete(e.key);
  if (e.live) MarketData.unsubscribeBars(`lower:${e.key}`);
}

function follow(e: Entry): void {
  if (e.live) return;
  e.live = true;
  MarketData.subscribeBars(`lower:${e.key}`, e.symbol, e.interval, (bar) => {
    if (entries.get(e.key) !== e) return;
    const last = e.bars[e.bars.length - 1];
    if (last && bar.timestamp === last.timestamp) e.bars[e.bars.length - 1] = bar;
    else if (!last || bar.timestamp > last.timestamp) e.bars.push(bar);
    else return;
    e.version++;
    tell();
  });
}

async function load(e: Entry): Promise<void> {
  e.loading = true;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const oldest = e.bars[0]?.timestamp;
      if (oldest !== undefined && (oldest <= e.from || !e.more)) break;
      const got = await MarketData.fetchBars(e.symbol, e.interval, oldest === undefined ? { limit: 1000 } : { limit: 1000, endTime: oldest - 1 });
      if (entries.get(e.key) !== e) return;
      const older = got.bars.filter((b) => oldest === undefined || b.timestamp < oldest);
      if (older.length === 0 && e.bars.length === 0) {
        // The source has no bars of this interval: not asked again before the retry delay, and at most three times.
        e.failedAt = Date.now();
        e.failures++;
        break;
      }
      e.more = got.hasMore && older.length > 0;
      if (older.length > 0) {
        // The live stream may have brought bars meanwhile: the page goes in front of them.
        const firstLive = e.bars[0]?.timestamp ?? Infinity;
        e.bars = [...older.filter((b) => b.timestamp < firstLive), ...e.bars];
        e.version++;
      }
      follow(e);
      tell();
      if (page === MAX_PAGES - 1) e.more = false;
    }
  } catch {
    e.failedAt = Date.now();
    e.failures++;
  } finally {
    e.loading = false;
    tell();
  }
}

/**
 * The bars of `interval` for a symbol from `from` on. They are loaded on the first call ('loading' until they reach
 * back to `from`); the same series serves every drawing that asks for it.
 */
export function lowerBars(symbol: string, interval: string, from: number): LowerBars {
  const key = `${symbol}|${interval}`;
  let e = entries.get(key);
  if (!e) {
    e = { key, symbol, interval, bars: [], from, loading: false, more: true, failedAt: 0, failures: 0, used: 0, live: false, version: 0 };
    entries.set(key, e);
    if (entries.size > MAX_SERIES) {
      const oldest = [...entries.values()].filter((x) => x !== e).sort((a, b) => a.used - b.used)[0];
      if (oldest) drop(oldest);
    }
  }
  e.used = Date.now();
  if (from < e.from) e.from = from;
  const ready = covered(e, from);
  // A failed load is tried again after a minute, three times in all: a drawing never polls a source.
  const failed = e.failedAt > 0 && (e.failures >= 3 || Date.now() - e.failedAt < RETRY_MS);
  if (!ready && !e.loading && !failed) void load(e);
  return { bars: e.bars, state: ready ? 'ready' : failed ? 'error' : 'loading', version: e.version };
}

/** What a series holds now, without asking for anything (the UI check works a profile out again from it). */
export function peekLowerBars(symbol: string, interval: string): KLineBar[] | null {
  const e = entries.get(`${symbol}|${interval}`);
  return e ? e.bars.slice() : null;
}

