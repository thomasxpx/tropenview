import { BinanceService, KLineBar } from './binance';
import { fetchHlCandles, HL_MAX_CANDLES, subscribeHlCandle } from './hyperliquid';
import { fetchBybitCandles, subscribeBybitCandle } from './bybit';
import { fetchOkxCandles, subscribeOkxCandle } from './okx';
import { fetchDexCandles, subscribeDexCandle } from './dex';
import { fetchAlpacaCandles, subscribeAlpacaCandle } from './alpaca';
import { bucketStart, intervalDef, intervalMs } from '../lib/intervals';
import { isSpreadId } from '../shared/spread';
import { fetchSpreadBars, subscribeSpreadBars } from './spreads';
import { fetchTvCandles, subscribeTvCandle, tvSessionOf } from './tv';
import { isTvSymbolId } from '../shared/tvfeed';
import { aggregateBars, intervalPlan } from './marketIntervals';
import { parseSymbolId, sourceLabel, sourceOf } from './symbolIds';

/**
 * Source-independent market data: history and live bars of any symbol id (services/symbolIds.ts), natively or
 * built from a smaller interval (services/marketIntervals.ts).
 */

/** Base bars of the bucket that is still forming, per symbol and resampled interval (seeds the live feed). */
const formingBase = new Map<string, KLineBar[]>();

// ---------------------------------------------------------------------------
// History and live bars
// ---------------------------------------------------------------------------

export interface BarsPage {
  bars: KLineBar[];
  /** Decimals needed to print this instrument's prices. */
  precision: number;
  /** Whether older bars can be requested. */
  hasMore: boolean;
}

const liveChannels = new Map<string, () => void>();

const pageCache = new Map<string, { at: number; page: Promise<BarsPage> }>();
/** Each chart updates its bars in place: it gets its own copies. */
const clonePage = (page: BarsPage): BarsPage => ({ ...page, bars: page.bars.map((b) => ({ ...b })) });

export const MarketData = {
  async fetchBars(id: string, interval: string, opts: { limit?: number; endTime?: number } = {}): Promise<BarsPage> {
    if (isSpreadId(id)) return fetchSpreadBars(id, interval, opts);
    const plan = intervalPlan(id, interval);
    if (!plan) throw new Error(`${sourceLabel(sourceOf(id))} has no ${intervalDef(interval).label} data.`);
    if (plan.factor === 1) return this.fetchNative(id, plan.base, opts);
    const want = opts.limit ?? 1000;
    const page = await this.fetchNative(id, plan.base, { limit: Math.min(5000, want * plan.factor), endTime: opts.endTime });
    let bars = aggregateBars(page.bars, interval);
    // The oldest bucket of a page is usually cut off: leave it to the next page.
    if (page.hasMore && bars.length > 1 && page.bars.length > 0 && page.bars[0].timestamp !== bars[0].timestamp) {
      bars = bars.slice(1);
    }
    if (opts.endTime === undefined && bars.length > 0) {
      const last = bars[bars.length - 1].timestamp;
      formingBase.set(`${id}|${interval}`, page.bars.filter((b) => b.timestamp >= last));
    }
    return { bars, precision: page.precision, hasMore: page.hasMore };
  },

  /**
   * One page of native bars. The same page asked for again within 10 s (the charts of a grid on one symbol, an
   * interval switched there and back) is served from memory, and a page of history for 5 minutes, so it costs
   * its request once. A latest page is not reused across a bar's close: the socket only corrects the forming bar.
   */
  fetchNative(id: string, interval: string, opts: { limit?: number; endTime?: number } = {}): Promise<BarsPage> {
    // A TradingView symbol's page belongs to the session it was asked in.
    const key = `${id}|${interval}|${opts.limit ?? 1000}|${opts.endTime ?? 'now'}${isTvSymbolId(id) ? `|${tvSessionOf(id, interval)}` : ''}`;
    const now = Date.now();
    const hit = pageCache.get(key);
    if (hit) {
      const fresh = opts.endTime !== undefined ? now - hit.at < 5 * 60_000 : now - hit.at < 10_000 && bucketStart(now, interval) === bucketStart(hit.at, interval);
      if (fresh) return hit.page.then(clonePage);
      pageCache.delete(key);
    }
    const page = this.loadNative(id, interval, opts);
    const entry = { at: now, page };
    pageCache.set(key, entry);
    page.then(
      () => {
        entry.at = Date.now();
      },
      () => {
        if (pageCache.get(key) === entry) pageCache.delete(key);
      }
    );
    if (pageCache.size > 40) {
      for (const [k, v] of pageCache) if (Date.now() - v.at > 5 * 60_000) pageCache.delete(k);
    }
    return page.then(clonePage);
  },

  async loadNative(id: string, interval: string, opts: { limit?: number; endTime?: number } = {}): Promise<BarsPage> {
    const parsed = parseSymbolId(id);
    const limit = opts.limit ?? 1000;
    if (parsed.source === 'hyperliquid') {
      const page = await fetchHlCandles(parsed.code, interval, {
        endTime: opts.endTime,
        limit: Math.min(limit, HL_MAX_CANDLES),
      });
      return page;
    }
    if (parsed.source === 'bybit') return fetchBybitCandles(parsed.code, interval, { endTime: opts.endTime, limit });
    if (parsed.source === 'okx') return fetchOkxCandles(parsed.code, interval, { endTime: opts.endTime, limit });
    if (parsed.source === 'dex') return fetchDexCandles(parsed.code, interval, { endTime: opts.endTime, limit });
    if (parsed.source === 'alpaca') return fetchAlpacaCandles(parsed.code, interval, { endTime: opts.endTime, limit });
    if (parsed.source === 'tv') return fetchTvCandles(parsed.id, interval, { endTime: opts.endTime, limit });
    const { bars, precision } = await BinanceService.fetchKlinesWithMeta(parsed.code, interval, limit, opts.endTime);
    return { bars, precision, hasMore: bars.length >= Math.min(limit, 1000) };
  },

  /** Live updates of the forming bar. `channel` identifies the consumer (one per chart). */
  subscribeBars(
    channel: string,
    id: string,
    interval: string,
    onBar: (bar: KLineBar) => void,
    initialBar?: KLineBar
  ): void {
    this.unsubscribeBars(channel);
    if (isSpreadId(id)) {
      // Each leg's live bar, recombined (the legs subscribe under channels of their own).
      liveChannels.set(channel, subscribeSpreadBars(channel, id, interval, onBar));
      return;
    }
    const plan = intervalPlan(id, interval);
    if (!plan) return;
    if (plan.factor === 1) {
      this.subscribeNative(channel, id, plan.base, onBar, initialBar);
      return;
    }
    // Resampled interval: follow the base interval and rebuild the forming bucket on every update.
    let bucket = (formingBase.get(`${id}|${interval}`) ?? []).slice();
    this.subscribeNative(channel, id, plan.base, (bar) => {
      const start = bucketStart(bar.timestamp, interval);
      if (bucket.length > 0 && bucketStart(bucket[0].timestamp, interval) !== start) bucket = [];
      const last = bucket[bucket.length - 1];
      if (last && last.timestamp === bar.timestamp) bucket[bucket.length - 1] = bar;
      else if (!last || bar.timestamp > last.timestamp) bucket.push(bar);
      else return;
      const merged = aggregateBars(bucket, interval)[0];
      if (merged) onBar({ ...merged, closeTime: start + intervalMs(interval) - 1 });
    });
  },

  subscribeNative(
    channel: string,
    id: string,
    interval: string,
    onBar: (bar: KLineBar) => void,
    initialBar?: KLineBar
  ): void {
    const parsed = parseSymbolId(id);
    if (parsed.source === 'hyperliquid') {
      liveChannels.set(channel, subscribeHlCandle(parsed.code, interval, onBar));
      return;
    }
    if (parsed.source === 'bybit') {
      liveChannels.set(channel, subscribeBybitCandle(parsed.code, interval, onBar));
      return;
    }
    if (parsed.source === 'okx') {
      liveChannels.set(channel, subscribeOkxCandle(parsed.code, interval, onBar));
      return;
    }
    if (parsed.source === 'dex') {
      liveChannels.set(channel, subscribeDexCandle(parsed.code, interval, onBar, initialBar));
      return;
    }
    if (parsed.source === 'alpaca') {
      liveChannels.set(channel, subscribeAlpacaCandle(parsed.code, interval, onBar, initialBar));
      return;
    }
    if (parsed.source === 'tv') {
      liveChannels.set(channel, subscribeTvCandle(parsed.id, interval, onBar));
      return;
    }
    const key = `md:${channel}`;
    BinanceService.subscribeKlines(key, parsed.code, interval, onBar, initialBar);
    liveChannels.set(channel, () => BinanceService.unsubscribe(key));
  },

  unsubscribeBars(channel: string): void {
    const off = liveChannels.get(channel);
    if (off) {
      liveChannels.delete(channel);
      try {
        off();
      } catch {
        /* ignore */
      }
    }
  },
};

