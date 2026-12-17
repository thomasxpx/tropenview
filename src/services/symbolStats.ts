import { useEffect, useState } from 'react';
import { MarketData } from './market';
import { sourceOf } from './symbolIds';
import type { KLineBar } from './binance';

/**
 * Figures of the details pane that need daily candles: performance over TradingView's six
 * periods, today's volume and the 30-day average. One request per symbol, kept for 30 minutes;
 * Hyperliquid requests are spaced at least 5 s apart (the home IP runs other Hyperliquid readers)
 * and only the symbol asked for last is fetched.
 */

type PerfPeriod = '1W' | '1M' | '3M' | '6M' | 'YTD' | '1Y';
export const PERF_PERIODS: PerfPeriod[] = ['1W', '1M', '3M', '6M', 'YTD', '1Y'];

interface SymbolStats {
  perf: Record<PerfPeriod, number | null>;
  /** Volume of the current daily bar, in base units. */
  dayVolume: number | null;
  /** Mean volume of the 30 daily bars before it. */
  avgVolume30: number | null;
  at: number;
}

const TTL_MS = 30 * 60 * 1000;
const HL_GAP_MS = 5000;
const DAY = 24 * 60 * 60 * 1000;

const cache = new Map<string, SymbolStats>();
const inFlight = new Set<string>();
const listeners = new Set<() => void>();
let lastHlAt = 0;
let hlWanted: string | null = null;
let hlTimer: ReturnType<typeof setTimeout> | null = null;

function emit(): void {
  listeners.forEach((l) => l());
}

function computeStats(bars: KLineBar[], now = Date.now()): SymbolStats {
  const perf = { '1W': null, '1M': null, '3M': null, '6M': null, YTD: null, '1Y': null } as Record<PerfPeriod, number | null>;
  const n = bars.length;
  if (n === 0) return { perf, dayVolume: null, avgVolume30: null, at: now };
  const last = bars[n - 1];
  /** Close of the last bar that started at or before `ts`; null when the history does not reach back that far. */
  const closeAt = (ts: number): number | null => {
    if (bars[0].timestamp > ts) return null;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid].timestamp <= ts) lo = mid;
      else hi = mid - 1;
    }
    return bars[lo].close;
  };
  const pct = (base: number | null): number | null => (base && base > 0 ? (last.close / base - 1) * 100 : null);
  const start = last.timestamp;
  perf['1W'] = pct(closeAt(start - 7 * DAY));
  perf['1M'] = pct(closeAt(start - 30 * DAY));
  perf['3M'] = pct(closeAt(start - 91 * DAY));
  perf['6M'] = pct(closeAt(start - 182 * DAY));
  perf['1Y'] = pct(closeAt(start - 365 * DAY));
  const yearStart = Date.UTC(new Date(start).getUTCFullYear(), 0, 1);
  perf.YTD = pct(closeAt(yearStart - 1));
  const prior = bars.slice(Math.max(0, n - 31), n - 1);
  const avg = prior.length > 0 ? prior.reduce((sum, b) => sum + b.volume, 0) / prior.length : null;
  return { perf, dayVolume: last.volume, avgVolume30: avg, at: now };
}

function run(id: string): void {
  if (inFlight.has(id)) return;
  inFlight.add(id);
  MarketData.fetchBars(id, '1d', { limit: 400 })
    .then(({ bars }) => {
      cache.set(id, computeStats(bars));
    })
    .catch(() => undefined)
    .finally(() => {
      inFlight.delete(id);
      emit();
    });
}

function request(id: string): void {
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TTL_MS) return;
  if (sourceOf(id) !== 'hyperliquid') {
    run(id);
    return;
  }
  hlWanted = id;
  if (hlTimer !== null) return;
  const wait = Math.max(0, lastHlAt + HL_GAP_MS - Date.now());
  hlTimer = setTimeout(() => {
    hlTimer = null;
    const next = hlWanted;
    hlWanted = null;
    if (!next) return;
    lastHlAt = Date.now();
    run(next);
  }, wait);
}

/** Daily-candle figures for the symbol shown in the details pane (undefined until loaded). */
export function useSymbolStats(id: string, enabled = true): SymbolStats | undefined {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const listener = () => bump((n) => n + 1);
    listeners.add(listener);
    request(id);
    return () => {
      listeners.delete(listener);
    };
  }, [id, enabled]);
  return cache.get(id);
}
