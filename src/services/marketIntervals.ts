import { BINANCE_INTERVALS, KLineBar } from './binance';
import { HL_INTERVALS } from './hyperliquid';
import { BYBIT_INTERVALS } from './bybit';
import { OKX_INTERVALS } from './okx';
import { DEX_INTERVALS } from './dex';
import { ALPACA_INTERVALS } from './alpaca';
import { bucketStart, intervalDef, nearestInterval, normalizeInterval } from '../lib/intervals';
import { parseSpreadId } from '../shared/spread';
import { spreadNativeIntervals, spreadPlan } from './spreads';
import { peekTvSymbol } from './tv';
import { TV_INTERVALS } from '../shared/tvfeed';
import { type SourceId, sourceOf } from './symbolIds';

const SOURCE_INTERVALS: Record<SourceId, string[]> = {
  binance: BINANCE_INTERVALS,
  hyperliquid: HL_INTERVALS,
  bybit: BYBIT_INTERVALS,
  okx: OKX_INTERVALS,
  dex: DEX_INTERVALS,
  alpaca: ALPACA_INTERVALS,
  tv: TV_INTERVALS,
  spread: [],
};

/** Economic data and the like come in days only (`has_intraday` false in TradingView's symbol facts). */
const TV_DAILY = ['1d', '1w', '1M'];

/** The intervals a symbol's source lists natively; for a spread the ones every leg lists. */
export function supportedIntervals(id: string): string[] {
  const source = sourceOf(id);
  if (source === 'tv') return peekTvSymbol(id)?.hasIntraday === false ? TV_DAILY : TV_INTERVALS;
  return source === 'spread' ? spreadNativeIntervals(id) : SOURCE_INTERVALS[source];
}

/**
 * How an interval is served for a symbol: natively (`factor` 1) or by
 * resampling `factor` bars of a shorter native interval. Null when the source
 * cannot provide it at all (seconds on Hyperliquid, for example).
 */
interface IntervalPlan {
  base: string;
  factor: number;
}

const planCache = new Map<string, IntervalPlan | null>();

export function intervalPlan(id: string, interval: string): IntervalPlan | null {
  const source = sourceOf(id);
  const iv = normalizeInterval(interval);
  // A spread has the intervals all of its legs can serve (computed on a shorter interval of theirs).
  if (source === 'spread') {
    // What is no spread at all ("Invalid symbol") leaves the chart's interval alone.
    if (!parseSpreadId(id)) return { base: iv, factor: 1 };
    const plan = spreadPlan(id, iv);
    return plan ? { base: plan.base, factor: plan.factor } : null;
  }
  // TradingView's feed: its own intervals only. Its bars follow the sessions (a stock's hour opens at half past),
  // so nothing is resampled on the clock here; months are built from months as everywhere.
  if (source === 'tv') {
    const native = supportedIntervals(id);
    if (native.includes(iv)) return { base: iv, factor: 1 };
    const def = intervalDef(iv);
    return def.unit === 'M' && def.span <= 12 ? { base: '1M', factor: def.span } : null;
  }
  const key = `${source}|${iv}`;
  const hit = planCache.get(key);
  if (hit !== undefined) return hit;
  const native = supportedIntervals(id);
  let plan: IntervalPlan | null = null;
  if (native.includes(iv)) {
    plan = { base: iv, factor: 1 };
  } else {
    const def = intervalDef(iv);
    // Months are built from months, weeks from weeks or days; everything else from the longest native divisor.
    const candidates = native
      .map((n) => intervalDef(n))
      .filter((n) => {
        if (def.unit === 'M') return n.unit === 'M' && def.span % n.span === 0;
        if (n.unit === 'M') return false;
        if (def.unit === 'w') return (n.unit === 'w' && def.span % n.span === 0) || n.value === '1d';
        if (n.unit === 'w') return false;
        return n.ms < def.ms && def.ms % n.ms === 0;
      })
      .sort((a, b) => b.ms - a.ms);
    const base = candidates[0];
    if (base) {
      const factor = def.unit === 'M' ? def.span / base.span : Math.round(def.ms / base.ms);
      if (factor <= 720) plan = { base: base.value, factor };
    }
  }
  planCache.set(key, plan);
  return plan;
}

export function isIntervalSupported(id: string, interval: string): boolean {
  return intervalPlan(id, interval) !== null;
}

/** The interval to use for `id` when the wanted one is not offered by its source. */
export function resolveInterval(id: string, interval: string): string {
  const iv = normalizeInterval(interval);
  return intervalPlan(id, iv) ? iv : nearestInterval(iv, supportedIntervals(id));
}

/** Folds bars of a shorter interval into bars of `interval`. */
export function aggregateBars(bars: KLineBar[], interval: string): KLineBar[] {
  const out: KLineBar[] = [];
  let cur: KLineBar | null = null;
  for (const b of bars) {
    const start = bucketStart(b.timestamp, interval);
    if (!cur || cur.timestamp !== start) {
      cur = {
        timestamp: start,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
        turnover: b.turnover,
        takerBuyVolume: b.takerBuyVolume,
      };
      out.push(cur);
    } else {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
      cur.volume += b.volume;
      if (b.turnover !== undefined) cur.turnover = (cur.turnover ?? 0) + b.turnover;
      if (b.takerBuyVolume !== undefined) cur.takerBuyVolume = (cur.takerBuyVolume ?? 0) + b.takerBuyVolume;
    }
  }
  return out;
}
