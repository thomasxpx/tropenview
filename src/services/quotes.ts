import { useSyncExternalStore } from 'react';
import { BinanceService, binanceStream, BinanceTicker } from './binance';
import { getHlSnapshot, getHlSpotUniverse, HlAssetCtx, hyperliquidStream, subscribeHlAssetCtx } from './hyperliquid';
import { MarketData } from './market';
import { ParsedSymbol, parseSymbolId } from './symbolIds';
import { BybitTicker, subscribeBybitTicker } from './bybit';
import { OkxTicker, subscribeOkxTicker } from './okx';
import { DexQuote, watchDexPair } from './dex';
import { AlpacaQuote, alpacaTickerOfTv, usStocksVersion, watchAlpacaQuote } from './alpaca';
import { peekTvSymbol, TvQuote, watchTvQuote } from './tv';
import { decimalsOf } from '../lib/format';
import { parseSpreadId, spreadLegs, spreadValue } from '../shared/spread';
import { extraHoursWithTrade, type ExtraHours, type FeedTrade } from '../shared/prepost';

/**
 * Live quotes for the watchlist, the details panel, alerts and the chart
 * header. Consumers declare which symbols they need (`watch`); the hub keeps
 * exactly one stream per symbol and notifies React at most 5 times a second.
 */

export interface Quote {
  id: string;
  price: number;
  /** Decimals needed to print the price (grows as more ticks are seen, never shrinks). */
  precision: number;
  changePct: number | null;
  changeAbs: number | null;
  prevClose: number | null;
  high24h: number | null;
  low24h: number | null;
  /** 24h volume in quote currency / USD. */
  volumeUsd: number | null;
  // Perpetuals only (Hyperliquid, Bybit)
  markPx?: number;
  oraclePx?: number;
  /** Hourly funding rate. */
  funding?: number;
  openInterestUsd?: number;
  /** TradingView's symbols: the market's state now ("market", "pre_market", "post_market", "night", "out_of_session", "holiday"). */
  session?: string | null;
  /** TradingView's symbols: seconds the data lags (0 for real-time). */
  delay?: number;
  /**
   * TradingView's symbols: the price of the pre-market, post-market or overnight session that runs now, with its
   * change from the regular close (null in any other session), and the time of the last regular price, seconds.
   */
  ext?: ExtraHours | null;
  lastTime?: number | null;
  updatedAt: number;
}

type Listener = () => void;

class QuoteHub {
  private quotes = new Map<string, Quote>();
  private owners = new Map<string, Set<string>>();
  private streams = new Map<string, () => void>();
  private listeners = new Set<Listener>();
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  private version = 0;
  private hlPollTimer: ReturnType<typeof setInterval> | null = null;
  private rangeRequested = new Map<string, number>();
  /** Leg id to the watched spreads that use it: a spread's quote is worked out from its legs' quotes. */
  private spreadsOf = new Map<string, Set<string>>();
  /** TradingView's symbols: the last quote of the feed, and Alpaca's latest trade while a pre- or post-market runs. */
  private tvLast = new Map<string, TvQuote>();
  private extTrades = new Map<string, FeedTrade>();
  private extStreams = new Map<string, () => void>();
  private pinnedTrades = new Map<string, FeedTrade>();

  constructor() {
    // The listing of US stocks loads on first use: the symbols that waited for it get their Alpaca trades then.
    usStocksVersion.subscribe(() => this.tvLast.forEach((q, id) => this.applyTv(id, q)));
  }

  get = (id: string): Quote | undefined => this.quotes.get(id);

  getVersion = (): number => this.version;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Declare the full set of symbols `owner` needs. Pass [] to release them. */
  watch(owner: string, ids: string[]): void {
    const next = new Set(ids.filter(Boolean));
    if (next.size === 0) this.owners.delete(owner);
    else this.owners.set(owner, next);
    this.sync();
  }

  /** Price seen on a chart stream: keeps the watchlist row in step with the chart. */
  feedPrice(id: string, price: number): void {
    const prev = this.quotes.get(id);
    if (!prev || !(price > 0) || prev.price === price) return;
    const changeAbs = prev.prevClose ? price - prev.prevClose : prev.changeAbs;
    const changePct = prev.prevClose ? (changeAbs! / prev.prevClose) * 100 : prev.changePct;
    this.put({
      ...prev,
      price,
      changeAbs,
      changePct,
      high24h: prev.high24h !== null ? Math.max(prev.high24h, price) : null,
      low24h: prev.low24h !== null ? Math.min(prev.low24h, price) : null,
      updatedAt: Date.now(),
    });
  }

  /**
   * Hyperliquid does not publish a 24h high/low, so it is built from the last
   * 24 hourly candles when a details view asks for it (once per 5 minutes).
   */
  ensureDayRange(id: string): void {
    const parsed = parseSymbolId(id);
    // The other sources publish the day's range with their ticker; an on-chain pool has none.
    if (parsed.source !== 'hyperliquid') return;
    const last = this.rangeRequested.get(id) ?? 0;
    if (Date.now() - last < 5 * 60 * 1000) return;
    this.rangeRequested.set(id, Date.now());
    MarketData.fetchBars(id, '1h', { limit: 24 })
      .then(({ bars }) => {
        if (bars.length === 0) return;
        let high = -Infinity;
        let low = Infinity;
        for (const b of bars) {
          if (b.high > high) high = b.high;
          if (b.low < low) low = b.low;
        }
        const prev = this.quotes.get(id);
        if (!prev) {
          // The quote has not arrived yet: let the next request try again.
          this.rangeRequested.delete(id);
          return;
        }
        if (!isFinite(high) || !isFinite(low)) return;
        this.put({
          ...prev,
          high24h: Math.max(high, prev.price),
          low24h: Math.min(low, prev.price),
        });
      })
      .catch(() => {
        this.rangeRequested.delete(id);
      });
  }

  private wanted(): Set<string> {
    const all = new Set<string>();
    this.owners.forEach((ids) =>
      ids.forEach((id) => {
        all.add(id);
        // A spread needs the quotes of its legs (they share the streams of the rows that show them alone).
        for (const leg of spreadLegs(id)) all.add(leg);
      })
    );
    return all;
  }

  private sync(): void {
    const wanted = this.wanted();

    for (const [id, off] of [...this.streams]) {
      if (!wanted.has(id)) {
        off();
        this.streams.delete(id);
      }
    }

    this.spreadsOf.clear();
    const newSpreads: string[] = [];
    const newBinance: ParsedSymbol[] = [];
    const newHlDexes = new Set<string>();
    wanted.forEach((id) => {
      const legs = spreadLegs(id);
      for (const leg of legs) {
        if (!this.spreadsOf.has(leg)) this.spreadsOf.set(leg, new Set());
        (this.spreadsOf.get(leg) as Set<string>).add(id);
      }
      if (this.streams.has(id)) return;
      const parsed = parseSymbolId(id);
      if (parsed.source === 'spread') {
        this.streams.set(id, () => {});
        newSpreads.push(id);
      } else if (parsed.source === 'hyperliquid') {
        this.streams.set(
          id,
          subscribeHlAssetCtx(parsed.code, (ctx) => this.applyHlCtx(id, ctx, !!parsed.spot))
        );
        newHlDexes.add(parsed.spot ? SPOT_DEX : parsed.dex);
      } else if (parsed.source === 'bybit') {
        this.streams.set(id, subscribeBybitTicker(parsed.code, (t) => this.applyBybit(id, t)));
      } else if (parsed.source === 'okx') {
        this.streams.set(id, subscribeOkxTicker(parsed.code, (t) => this.applyOkx(id, t, parsed.code.endsWith('-SWAP'))));
      } else if (parsed.source === 'dex') {
        this.streams.set(id, watchDexPair(id, (q) => this.applyDex(id, q)));
      } else if (parsed.source === 'alpaca') {
        this.streams.set(id, watchAlpacaQuote(parsed.code, (q) => this.applyAlpaca(id, q)));
      } else if (parsed.source === 'tv') {
        const off = watchTvQuote(id, (q) => this.applyTv(id, q));
        this.streams.set(id, () => {
          off();
          this.dropExtTrades(id);
          this.tvLast.delete(id);
        });
      } else {
        this.streams.set(
          id,
          binanceStream.subscribe(`${parsed.code.toLowerCase()}@ticker`, (data) => this.applyBinanceStream(id, data))
        );
        newBinance.push(parsed);
      }
    });

    newSpreads.forEach((id) => this.applySpread(id));
    if (newBinance.length > 0) void this.loadBinanceSnapshot(newBinance);
    // The socket answers a subscription with the current context, so REST (weight 20 per dex) is only the
    // fallback for symbols the socket has not filled in after 3 s.
    if (newHlDexes.size > 0) {
      window.setTimeout(() => {
        newHlDexes.forEach((dex) => {
          const missing = [...this.wanted()].some((id) => {
            const parsed = parseSymbolId(id);
            return parsed.source === 'hyperliquid' && (parsed.spot ? SPOT_DEX : parsed.dex) === dex && !this.quotes.has(id);
          });
          if (missing) void this.loadHlSnapshot(dex);
        });
      }, 3000);
    }
    this.updateHlFallbackPoll(wanted);
  }

  private async loadBinanceSnapshot(symbols: ParsedSymbol[]): Promise<void> {
    const tickers = await BinanceService.fetchTickers(symbols.map((s) => s.code));
    const byCode = new Map(tickers.map((t) => [t.symbol, t]));
    symbols.forEach((s) => {
      const t = byCode.get(s.code);
      if (t && !this.quotes.has(s.id)) this.applyBinanceTicker(s.id, t);
    });
  }

  private async loadHlSnapshot(dex: string): Promise<void> {
    try {
      if (dex === SPOT_DEX) {
        // Spot: the pair list (cached 10 minutes) carries mark price, previous day and volume.
        const pairs = new Map((await getHlSpotUniverse()).map((p) => [p.coin, p]));
        this.wanted().forEach((id) => {
          const parsed = parseSymbolId(id);
          const pair = parsed.source === 'hyperliquid' && parsed.spot ? pairs.get(parsed.code) : undefined;
          if (!pair || this.quotes.has(id)) return;
          this.applyHlCtx(
            id,
            { coin: pair.coin, markPx: pair.markPx, markPxStr: String(pair.markPx), midPx: null, oraclePx: 0, prevDayPx: pair.prevDayPx, dayNtlVlm: pair.dayNtlVlm, funding: 0, openInterest: 0 },
            true
          );
        });
        return;
      }
      const snapshot = await getHlSnapshot(dex);
      this.wanted().forEach((id) => {
        const parsed = parseSymbolId(id);
        if (parsed.source !== 'hyperliquid' || parsed.spot || parsed.dex !== dex) return;
        const ctx = snapshot.get(parsed.code);
        if (ctx) this.applyHlCtx(id, ctx);
      });
    } catch (err) {
      console.warn('Hyperliquid snapshot failed', err);
    }
  }

  /**
   * Safety net while the Hyperliquid socket is down: refresh watched dexes
   * from REST every 15 s (well above the 5 s floor). Idle while the socket works.
   */
  private updateHlFallbackPoll(wanted: Set<string>): void {
    const hasHl = [...wanted].some((id) => parseSymbolId(id).source === 'hyperliquid');
    if (!hasHl) {
      if (this.hlPollTimer !== null) {
        clearInterval(this.hlPollTimer);
        this.hlPollTimer = null;
      }
      return;
    }
    if (this.hlPollTimer !== null) return;
    this.hlPollTimer = setInterval(() => {
      if (hyperliquidStream.isConnected() || document.hidden) return;
      const dexes = new Set<string>();
      this.wanted().forEach((id) => {
        const parsed = parseSymbolId(id);
        // Spot has no cheap snapshot (its list is cached for 10 minutes): its rows wait for the socket.
        if (parsed.source === 'hyperliquid' && !parsed.spot) dexes.add(parsed.dex);
      });
      dexes.forEach((dex) => void this.loadHlSnapshot(dex));
    }, 15000);
  }

  private precisionFor(id: string, ...values: Array<string | undefined>): number {
    let p = this.quotes.get(id)?.precision ?? 0;
    for (const v of values) {
      if (v === undefined) continue;
      const d = decimalsOf(v);
      if (d > p) p = d;
    }
    return p;
  }

  private applyBinanceTicker(id: string, t: BinanceTicker): void {
    const price = parseFloat(t.lastPrice);
    if (!(price > 0)) return;
    const open = parseFloat(t.openPrice);
    this.put({
      id,
      price,
      precision: this.precisionFor(id, t.lastPrice, t.openPrice, t.highPrice, t.lowPrice, t.bidPrice, t.askPrice),
      changePct: parseFloat(t.priceChangePercent),
      changeAbs: parseFloat(t.priceChange),
      prevClose: open > 0 ? open : null,
      high24h: parseFloat(t.highPrice) || null,
      low24h: parseFloat(t.lowPrice) || null,
      volumeUsd: parseFloat(t.quoteVolume) || null,
      updatedAt: Date.now(),
    });
  }

  private applyBinanceStream(id: string, d: any): void {
    if (!d || d.e !== '24hrTicker') return;
    const price = parseFloat(d.c);
    if (!(price > 0)) return;
    const open = parseFloat(d.o);
    this.put({
      id,
      price,
      precision: this.precisionFor(id, d.c, d.o, d.h, d.l, d.b, d.a),
      changePct: parseFloat(d.P),
      changeAbs: parseFloat(d.p),
      prevClose: open > 0 ? open : null,
      high24h: parseFloat(d.h) || null,
      low24h: parseFloat(d.l) || null,
      volumeUsd: parseFloat(d.q) || null,
      updatedAt: Date.now(),
    });
  }

  private applyBybit(id: string, t: BybitTicker): void {
    const price = parseFloat(t.lastPrice);
    if (!(price > 0)) return;
    const prev = parseFloat(t.prevPrice24h);
    const prevClose = prev > 0 ? prev : null;
    const funding = t.fundingRate !== undefined && t.fundingRate !== '' ? parseFloat(t.fundingRate) : NaN;
    const hours = parseFloat(t.fundingIntervalHour ?? '8') || 8;
    const oi = t.openInterestValue !== undefined ? parseFloat(t.openInterestValue) : NaN;
    this.put({
      id,
      price,
      precision: this.precisionFor(id, t.lastPrice, t.highPrice24h, t.lowPrice24h),
      changePct: prevClose !== null ? ((price - prevClose) / prevClose) * 100 : null,
      changeAbs: prevClose !== null ? price - prevClose : null,
      prevClose,
      high24h: parseFloat(t.highPrice24h) || null,
      low24h: parseFloat(t.lowPrice24h) || null,
      volumeUsd: parseFloat(t.turnover24h) || null,
      markPx: t.markPrice ? parseFloat(t.markPrice) : undefined,
      oraclePx: t.indexPrice ? parseFloat(t.indexPrice) : undefined,
      // Bybit quotes the rate per funding interval (8 hours on most contracts): the app shows it per hour.
      funding: isFinite(funding) ? funding / hours : undefined,
      openInterestUsd: isFinite(oi) && oi > 0 ? oi : undefined,
      updatedAt: Date.now(),
    });
  }

  private applyOkx(id: string, t: OkxTicker, swap: boolean): void {
    const price = parseFloat(t.last);
    if (!(price > 0)) return;
    const open = parseFloat(t.open24h);
    const prevClose = open > 0 ? open : null;
    const volume = parseFloat(t.volCcy24h);
    this.put({
      id,
      price,
      precision: this.precisionFor(id, t.last, t.open24h, t.high24h, t.low24h),
      changePct: prevClose !== null ? ((price - prevClose) / prevClose) * 100 : null,
      changeAbs: prevClose !== null ? price - prevClose : null,
      prevClose,
      high24h: parseFloat(t.high24h) || null,
      low24h: parseFloat(t.low24h) || null,
      // Spot reports the volume in the quote currency, a swap in the base coin.
      volumeUsd: isFinite(volume) && volume > 0 ? (swap ? volume * price : volume) : null,
      updatedAt: Date.now(),
    });
  }

  private applyDex(id: string, q: DexQuote): void {
    if (!(q.price > 0)) return;
    const prevClose = q.changePct !== null && q.changePct > -100 ? q.price / (1 + q.changePct / 100) : null;
    this.put({
      id,
      price: q.price,
      precision: Math.max(2, Math.min(10, 4 - Math.floor(Math.log10(q.price)))),
      changePct: q.changePct,
      changeAbs: prevClose !== null ? q.price - prevClose : null,
      prevClose,
      high24h: null,
      low24h: null,
      volumeUsd: q.volumeUsd,
      updatedAt: Date.now(),
    });
  }

  private applyAlpaca(id: string, q: AlpacaQuote): void {
    if (!(q.price > 0)) return;
    const changeAbs = q.prevClose !== null ? q.price - q.prevClose : null;
    this.put({
      id,
      price: q.price,
      precision: q.price < 1 ? 4 : 2,
      changePct: q.prevClose !== null ? (changeAbs! / q.prevClose) * 100 : null,
      changeAbs,
      prevClose: q.prevClose,
      high24h: q.high,
      low24h: q.low,
      volumeUsd: q.volume !== null ? q.volume * q.price : null,
      updatedAt: Date.now(),
    });
  }

  /**
   * A US stock of TradingView's feed in its pre- or post-market: the latest trade of Alpaca's IEX feed is followed
   * for as long as that session runs (through Alpaca's one socket and its snapshot, when the browser has keys), and
   * released when the regular session or the night begins.
   */
  private syncExtTrades(id: string, q: TvQuote): void {
    const ticker = q.ext && q.ext.session !== 'night' ? alpacaTickerOfTv(id) : null;
    if (ticker && !this.extStreams.has(id)) {
      // Held before the watch starts: a known snapshot answers at once, from inside the call.
      this.extStreams.set(id, () => undefined);
      const off = watchAlpacaQuote(ticker, (a) => {
        if (a.lastTradeAt === null) return;
        this.extTrades.set(id, { price: a.price, time: a.lastTradeAt });
        const last = this.tvLast.get(id);
        if (last) this.applyTv(id, last);
      });
      if (this.extStreams.has(id)) this.extStreams.set(id, off);
      else off();
    } else if (!ticker && this.extStreams.has(id)) this.dropExtTrades(id);
  }

  private dropExtTrades(id: string): void {
    this.extStreams.get(id)?.();
    this.extStreams.delete(id);
    this.extTrades.delete(id);
  }

  /** For the checks: a latest trade as Alpaca's feed would give it for one of TradingView's symbols (null: none again). */
  pinExtTrade(id: string, trade: FeedTrade | null): void {
    if (trade) this.pinnedTrades.set(id, trade);
    else this.pinnedTrades.delete(id);
    const last = this.tvLast.get(id);
    if (last) this.applyTv(id, last);
  }

  /** One of TradingView's symbols, from the box service's quote stream. A yield or a rate may be zero or below. */
  private applyTv(id: string, q: TvQuote): void {
    if (!isFinite(q.price)) return;
    this.tvLast.set(id, q);
    this.syncExtTrades(id, q);
    // The price of a pre- or post-market: Alpaca's latest trade when it was made in this session, else TradingView's.
    const trade = this.pinnedTrades.get(id) ?? this.extTrades.get(id) ?? null;
    const ext = q.ext && trade ? extraHoursWithTrade(q.ext, q.price, trade, peekTvSymbol(id), Date.now()) : q.ext;
    this.put({
      id,
      price: q.price,
      precision: q.precision,
      changePct: q.changePct,
      changeAbs: q.change,
      prevClose: q.prevClose,
      high24h: q.high,
      low24h: q.low,
      // Shares or contracts times the price; an index or a yield has no volume.
      volumeUsd: q.volume !== null && q.volume > 0 ? q.volume * q.price : null,
      session: q.session,
      delay: q.delay,
      ext,
      lastTime: q.lastTime,
      updatedAt: Date.now(),
    });
  }

  private applyHlCtx(id: string, ctx: HlAssetCtx, spot = false): void {
    const price = ctx.markPx;
    if (!(price > 0)) return;
    const prev = this.quotes.get(id);
    const prevClose = ctx.prevDayPx > 0 ? ctx.prevDayPx : null;
    const changeAbs = prevClose !== null ? price - prevClose : null;
    this.put({
      id,
      price,
      precision: hlPrecision(price, spot ? 8 : 6),
      changePct: prevClose !== null ? (changeAbs! / prevClose) * 100 : null,
      changeAbs,
      prevClose,
      high24h: prev?.high24h !== undefined && prev?.high24h !== null ? Math.max(prev.high24h, price) : null,
      low24h: prev?.low24h !== undefined && prev?.low24h !== null ? Math.min(prev.low24h, price) : null,
      volumeUsd: ctx.dayNtlVlm > 0 ? ctx.dayNtlVlm : null,
      markPx: ctx.markPx,
      oraclePx: ctx.oraclePx > 0 ? ctx.oraclePx : undefined,
      funding: spot ? undefined : ctx.funding,
      openInterestUsd: ctx.openInterest > 0 ? ctx.openInterest * (ctx.oraclePx > 0 ? ctx.oraclePx : price) : undefined,
      updatedAt: Date.now(),
    });
  }

  /**
   * A spread's quote: the expression over its legs' last prices, and its change against the same expression over
   * their previous closes. The decimals are the first symbol's, as TradingView takes a spread's price scale.
   */
  private applySpread(id: string): void {
    const spec = parseSpreadId(id);
    if (!spec) return;
    const first = this.quotes.get(spec.legs[0]);
    const price = spreadValue(spec.ast, (leg) => this.quotes.get(leg)?.price);
    if (!first || !Number.isFinite(price)) return;
    const prev = spreadValue(spec.ast, (leg) => this.quotes.get(leg)?.prevClose ?? undefined);
    const prevClose = Number.isFinite(prev) ? prev : null;
    const changeAbs = prevClose !== null ? price - prevClose : null;
    this.quotes.set(id, {
      id,
      price,
      precision: first.precision,
      changePct: changeAbs !== null && prevClose ? (changeAbs / Math.abs(prevClose)) * 100 : null,
      changeAbs,
      prevClose,
      high24h: null,
      low24h: null,
      volumeUsd: null,
      updatedAt: Date.now(),
    });
    this.emitSoon();
  }

  private put(quote: Quote): void {
    this.quotes.set(quote.id, quote);
    this.spreadsOf.get(quote.id)?.forEach((spread) => this.applySpread(spread));
    this.emitSoon();
  }

  private emitSoon(): void {
    if (this.emitTimer !== null) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.version++;
      this.listeners.forEach((l) => l());
    }, 200);
  }
}

export const quoteHub = new QuoteHub();

/** Live quote for one symbol (re-renders only when that quote changes). */
export function useQuote(id: string | null | undefined): Quote | undefined {
  return useSyncExternalStore(
    quoteHub.subscribe,
    () => (id ? quoteHub.get(id) : undefined),
    () => undefined
  );
}

/** Re-render whenever any watched quote changes (lists that sort by price or change). */
export function useQuoteVersion(): number {
  return useSyncExternalStore(quoteHub.subscribe, quoteHub.getVersion, () => 0);
}

/**
 * Hyperliquid prices carry five significant figures and at most six decimals.
 * Mark prices come with more digits than that, so they are shown at the precision of the order book.
 */
function hlPrecision(price: number, maxDecimals = 6): number {
  if (!(price > 0)) return 2;
  const digits = Math.floor(Math.log10(price)) + 1;
  return Math.max(0, Math.min(maxDecimals, 5 - digits));
}

/** The key of Hyperliquid's spot pairs among the dexes whose snapshot is the REST fallback. */
const SPOT_DEX = '\u0000spot';
