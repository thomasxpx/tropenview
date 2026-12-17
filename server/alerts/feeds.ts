/**
 * Prices for the symbols that have an active alert.
 *
 * One WebSocket per exchange endpoint, opened with the first symbol and closed with the last (the app's own
 * TopicSocket: reconnect with backoff, ping, subscribe again): Binance, Hyperliquid (perps, HIP-3 and spot on the
 * one socket), Bybit spot and linear, OKX business. All through the 1 minute candle stream (see candles.ts).
 * No REST at all for these: the home IP is shared with the browser and with paperstrategy's Hyperliquid readers.
 *
 * On-chain pools have no stream: DexScreener is asked for the pools that are due, each at most every 30 s, up to
 * 30 pools per request. Alpaca stocks are polled the same way and only when the box has keys (the free plan
 * allows one stream, and that one belongs to the browser).
 */
import { TopicSocket, type TopicSocketProtocol } from '../../src/services/topicSocket.ts';
import { alertSourceOf } from '../../src/shared/alerts.ts';
import { candleTicks, tickTime, type Candle } from './candles.ts';
import { SpreadRouter } from './spreads.ts';
import type { TvFeed } from './tvfeed.ts';

type OnTick = (symbol: string, price: number, time: number) => void;

interface FeedStatus {
  name: string;
  kind: 'socket' | 'poll';
  connected: boolean;
  symbols: number;
  lastMessageAt: number | null;
  /** Times the socket came up since the start; above 1 means it reconnected. */
  connects?: number;
  requests?: number;
  pausedUntil?: number | null;
  note?: string;
}

interface Feed {
  set(symbols: string[]): void;
  live(symbol: string): boolean;
  status(): FeedStatus;
  last(symbol: string): { price: number; time: number } | null;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : parseFloat(String(v)));

// ---------------------------------------------------------------------------
// Socket feeds
// ---------------------------------------------------------------------------

interface SocketSpec {
  protocol: TopicSocketProtocol;
  /** The topic that carries a symbol's 1 minute candle. */
  topicOf: (symbol: string) => string | null;
  /** The candles in one message of that topic. */
  candles: (data: any) => Candle[];
}

class CandleSocketFeed implements Feed {
  private socket: TopicSocket;
  private subs = new Map<string, () => void>();
  private seen = new Map<string, Candle>();
  private lastTick = new Map<string, { price: number; time: number }>();
  private lastMessageAt: number | null = null;
  private connects = 0;
  private spec: SocketSpec;
  private onTick: OnTick;

  constructor(spec: SocketSpec, onTick: OnTick, log: (line: string) => void) {
    this.spec = spec;
    this.onTick = onTick;
    this.socket = new TopicSocket(spec.protocol);
    this.socket.onStatus((connected) => {
      if (connected) this.connects++;
      log(`feed ${spec.protocol.name}: ${connected ? 'connected' : 'disconnected'} (${this.subs.size} symbols)`);
    });
  }

  set(symbols: string[]): void {
    const wanted = new Set(symbols);
    for (const [symbol, off] of this.subs) {
      if (wanted.has(symbol)) continue;
      off();
      this.subs.delete(symbol);
      this.seen.delete(symbol);
      this.lastTick.delete(symbol);
    }
    for (const symbol of wanted) {
      if (this.subs.has(symbol)) continue;
      const topic = this.spec.topicOf(symbol);
      if (!topic) continue;
      this.subs.set(
        symbol,
        this.socket.subscribe(topic, (data) => this.onData(symbol, data))
      );
    }
  }

  private onData(symbol: string, data: any): void {
    const now = Date.now();
    this.lastMessageAt = now;
    let candles: Candle[];
    try {
      candles = this.spec.candles(data);
    } catch {
      return;
    }
    for (const candle of candles) {
      const prices = candleTicks(this.seen.get(symbol), candle);
      if (prices.length === 0) continue;
      this.seen.set(symbol, candle);
      const time = tickTime(candle, now);
      for (const price of prices) {
        this.lastTick.set(symbol, { price, time });
        this.onTick(symbol, price, time);
      }
    }
  }

  live(symbol: string): boolean {
    return this.subs.has(symbol) && this.socket.isConnected();
  }

  last(symbol: string): { price: number; time: number } | null {
    return this.lastTick.get(symbol) ?? null;
  }

  status(): FeedStatus {
    return {
      name: this.spec.protocol.name,
      kind: 'socket',
      connected: this.socket.isConnected(),
      symbols: this.subs.size,
      lastMessageAt: this.lastMessageAt,
      connects: this.connects,
    };
  }
}

let binanceId = 1;
const binance: SocketSpec = {
  protocol: {
    name: 'Binance',
    url: 'wss://stream.binance.com:9443/stream',
    subscribe: (topics) => [{ method: 'SUBSCRIBE', params: topics, id: ++binanceId }],
    unsubscribe: (topics) => [{ method: 'UNSUBSCRIBE', params: topics, id: ++binanceId }],
    route: (msg) => (msg && typeof msg.stream === 'string' && msg.data ? [{ topic: msg.stream, data: msg.data }] : null),
    // Binance pings at the protocol level, which a client does not see: this question every 30 s is answered, so
    // a socket that went silent is told from a symbol that does not trade.
    ping: { everyMs: 30_000, payload: { method: 'LIST_SUBSCRIPTIONS', id: 1 } },
    batch: 100,
  },
  topicOf: (symbol) => `${symbol.toLowerCase()}@kline_1m`,
  candles: (data) => {
    const k = data?.k;
    return k ? [{ t: Number(k.t), o: num(k.o), h: num(k.h), l: num(k.l), c: num(k.c) }] : [];
  },
};

/** `HL:BTC` → `BTC`, `HL:xyz:AAPL` → `xyz:AAPL`, `HL:spot:@107` → `@107`: the coin Hyperliquid's feeds name. */
export function hyperliquidCoin(symbol: string): string {
  return symbol.startsWith('HL:spot:') ? symbol.slice('HL:spot:'.length) : symbol.slice('HL:'.length);
}

const hlSub = (topic: string) => ({ type: 'candle', coin: topic.slice('candle:'.length), interval: '1m' });
const hyperliquid: SocketSpec = {
  protocol: {
    name: 'Hyperliquid',
    url: 'wss://api.hyperliquid.xyz/ws',
    subscribe: (topics) => topics.map((t) => ({ method: 'subscribe', subscription: hlSub(t) })),
    unsubscribe: (topics) => topics.map((t) => ({ method: 'unsubscribe', subscription: hlSub(t) })),
    route: (msg) => (msg?.channel === 'candle' && msg.data && msg.data.i === '1m' ? [{ topic: `candle:${msg.data.s}`, data: msg.data }] : null),
    ping: { everyMs: 30_000, payload: { method: 'ping' } },
    batch: 20,
  },
  topicOf: (symbol) => `candle:${hyperliquidCoin(symbol)}`,
  candles: (d) => [{ t: Number(d.t), o: num(d.o), h: num(d.h), l: num(d.l), c: num(d.c) }],
};

/** `BYBIT:BTCUSDT` → spot BTCUSDT, `BYBIT:BTCUSDT.P` → linear BTCUSDT, `BYBIT:BTCUSDC.P` → linear BTCPERP (as services/bybit.ts). */
export function bybitMarket(symbol: string): { category: 'spot' | 'linear'; symbol: string } {
  const ticker = symbol.slice('BYBIT:'.length);
  if (!ticker.endsWith('.P')) return { category: 'spot', symbol: ticker };
  const pair = ticker.slice(0, -2);
  if (pair.endsWith('USDC') && pair.length > 4 && !pair.endsWith('USDT')) return { category: 'linear', symbol: `${pair.slice(0, -4)}PERP` };
  return { category: 'linear', symbol: pair };
}

const bybit = (category: 'spot' | 'linear'): SocketSpec => ({
  protocol: {
    name: `Bybit ${category}`,
    url: `wss://stream.bybit.com/v5/public/${category}`,
    subscribe: (topics) => [{ op: 'subscribe', args: topics }],
    unsubscribe: (topics) => [{ op: 'unsubscribe', args: topics }],
    route: (msg) => (msg && typeof msg.topic === 'string' ? [{ topic: msg.topic, data: msg }] : null),
    ping: { everyMs: 20_000, payload: { op: 'ping' } },
    batch: 10,
  },
  topicOf: (symbol) => `kline.1.${bybitMarket(symbol).symbol}`,
  candles: (msg) => (msg.data ?? []).map((k: any) => ({ t: Number(k.start), o: num(k.open), h: num(k.high), l: num(k.low), c: num(k.close) })),
});

const okxArg = (topic: string) => {
  const cut = topic.indexOf(':');
  return { channel: topic.slice(0, cut), instId: topic.slice(cut + 1) };
};
const okx: SocketSpec = {
  protocol: {
    name: 'OKX',
    url: 'wss://ws.okx.com/ws/v5/business',
    subscribe: (topics) => [{ op: 'subscribe', args: topics.map(okxArg) }],
    unsubscribe: (topics) => [{ op: 'unsubscribe', args: topics.map(okxArg) }],
    route: (msg) => (msg?.arg && Array.isArray(msg.data) ? [{ topic: `${msg.arg.channel}:${msg.arg.instId}`, data: msg.data }] : null),
    // OKX closes a socket that is silent for 30 s; the ping is the text "ping".
    ping: { everyMs: 20_000, payload: 'ping' },
    batch: 50,
  },
  topicOf: (symbol) => `candle1m:${symbol.slice('OKX:'.length)}`,
  candles: (rows) => (rows as string[][]).map((r) => ({ t: Number(r[0]), o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]) })),
};

// ---------------------------------------------------------------------------
// Polled feeds
// ---------------------------------------------------------------------------

interface PollSpec {
  name: string;
  /** Each symbol at most this often. */
  everyMs: number;
  /** Symbols per request. */
  batch: number;
  /** What groups symbols into one request (the chain of a pool). */
  groupOf: (symbol: string) => string;
  /** Asks for a group's symbols and returns the prices it got. */
  fetchPrices: (group: string, symbols: string[]) => Promise<Map<string, number>>;
  note?: string;
}

class PollFeed implements Feed {
  private due = new Map<string, number>();
  private lastTick = new Map<string, { price: number; time: number }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private lastMessageAt: number | null = null;
  private okAt: number | null = null;
  private requests = 0;
  private pausedUntil: number | null = null;
  private pauseMs = 0;
  private spec: PollSpec;
  private onTick: OnTick;
  private log: (line: string) => void;

  constructor(spec: PollSpec, onTick: OnTick, log: (line: string) => void) {
    this.spec = spec;
    this.onTick = onTick;
    this.log = log;
  }

  set(symbols: string[]): void {
    const wanted = new Set(symbols);
    for (const symbol of [...this.due.keys()]) {
      if (!wanted.has(symbol)) {
        this.due.delete(symbol);
        this.lastTick.delete(symbol);
      }
    }
    for (const symbol of wanted) if (!this.due.has(symbol)) this.due.set(symbol, 0);
    if (this.due.size > 0 && this.timer === null) {
      this.timer = setInterval(() => void this.round(), 5000);
      setTimeout(() => void this.round(), 300);
    } else if (this.due.size === 0 && this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async round(): Promise<void> {
    if (this.busy) return;
    const now = Date.now();
    if (this.pausedUntil !== null) {
      if (now < this.pausedUntil) return;
      this.pausedUntil = null;
    }
    const ready = [...this.due].filter(([, at]) => at <= now).map(([symbol]) => symbol);
    if (ready.length === 0) return;
    this.busy = true;
    try {
      const groups = new Map<string, string[]>();
      for (const symbol of ready) {
        const key = this.spec.groupOf(symbol);
        groups.set(key, [...(groups.get(key) ?? []), symbol]);
      }
      let first = true;
      for (const [group, all] of groups) {
        for (let i = 0; i < all.length; i += this.spec.batch) {
          const symbols = all.slice(i, i + this.spec.batch);
          if (!first) await new Promise((resolve) => setTimeout(resolve, 1000));
          first = false;
          // Asked or failed, the next time is a full period away: a failing host is not asked faster.
          const next = Date.now() + this.spec.everyMs;
          symbols.forEach((s) => this.due.has(s) && this.due.set(s, next));
          this.requests++;
          try {
            const prices = await this.spec.fetchPrices(group, symbols);
            const time = Date.now();
            this.lastMessageAt = time;
            this.okAt = time;
            this.pauseMs = 0;
            for (const [symbol, price] of prices) {
              if (!this.due.has(symbol) || !isFinite(price) || !(price > 0)) continue;
              this.lastTick.set(symbol, { price, time });
              this.onTick(symbol, price, time);
            }
          } catch (err) {
            const status = (err as { status?: number }).status;
            if (status === 429 || status === 418 || status === 403) {
              // Told to slow down: stop for 5 minutes, twice as long each time, up to an hour.
              this.pauseMs = Math.min(3_600_000, Math.max(300_000, this.pauseMs * 2));
              this.pausedUntil = Date.now() + this.pauseMs;
              this.log(`feed ${this.spec.name}: HTTP ${status}, paused for ${Math.round(this.pauseMs / 60_000)} min`);
              return;
            }
            this.log(`feed ${this.spec.name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    } finally {
      this.busy = false;
    }
  }

  live(symbol: string): boolean {
    // Up when the last answers are recent: three periods without one and the prices are stale.
    return this.due.has(symbol) && this.okAt !== null && Date.now() - this.okAt < this.spec.everyMs * 3;
  }

  last(symbol: string): { price: number; time: number } | null {
    return this.lastTick.get(symbol) ?? null;
  }

  status(): FeedStatus {
    return {
      name: this.spec.name,
      kind: 'poll',
      connected: this.okAt !== null && Date.now() - this.okAt < this.spec.everyMs * 3,
      symbols: this.due.size,
      lastMessageAt: this.lastMessageAt,
      requests: this.requests,
      pausedUntil: this.pausedUntil,
      note: this.spec.note,
    };
  }
}

class HttpError extends Error {
  status: number;
  constructor(status: number, host: string) {
    super(`${host} returned ${status}`);
    this.status = status;
  }
}

async function getJson(url: string, host: string, headers?: Record<string, string>): Promise<any> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new HttpError(res.status, host);
  return res.json();
}

/** `DEX:<DexScreener chain>:<pool address>` */
function dexParts(symbol: string): { chain: string; pool: string } {
  const rest = symbol.slice('DEX:'.length);
  const cut = rest.indexOf(':');
  return { chain: rest.slice(0, cut), pool: rest.slice(cut + 1) };
}

const dexscreener: PollSpec = {
  name: 'DexScreener',
  everyMs: 30_000,
  batch: 30,
  groupOf: (symbol) => dexParts(symbol).chain,
  fetchPrices: async (chain, symbols) => {
    const pools = symbols.map((s) => dexParts(s).pool);
    const data = await getJson(`https://api.dexscreener.com/latest/dex/pairs/${encodeURIComponent(chain)}/${pools.map(encodeURIComponent).join(',')}`, 'DexScreener');
    const out = new Map<string, number>();
    for (const pair of data?.pairs ?? []) {
      const address = String(pair?.pairAddress ?? '').toLowerCase();
      const symbol = symbols.find((s) => dexParts(s).pool.toLowerCase() === address);
      if (symbol) out.set(symbol, parseFloat(pair.priceUsd));
    }
    return out;
  },
};

const alpaca = (keyId: string, secret: string): PollSpec => ({
  name: 'Alpaca',
  everyMs: 30_000,
  batch: 50,
  groupOf: () => 'stocks',
  note: 'polled: the free plan allows one stream, which the browser uses',
  fetchPrices: async (_group, symbols) => {
    const tickers = symbols.map((s) => s.slice('ALPACA:'.length));
    const data = await getJson(`https://data.alpaca.markets/v2/stocks/trades/latest?feed=iex&symbols=${tickers.map(encodeURIComponent).join(',')}`, 'Alpaca', {
      'APCA-API-KEY-ID': keyId,
      'APCA-API-SECRET-KEY': secret,
    });
    const out = new Map<string, number>();
    for (const [ticker, trade] of Object.entries<any>(data?.trades ?? {})) out.set(`ALPACA:${ticker}`, Number(trade?.p));
    return out;
  },
});

// ---------------------------------------------------------------------------
// TradingView's feed
// ---------------------------------------------------------------------------

/**
 * TradingView's symbols (TVC:US10Y, NASDAQ:AAPL, ECONOMICS:USINTR) are priced by the last price of the one quote
 * session on the service's one TradingView socket: the same session the pages' watchlists read, no series and no
 * connection of its own.
 */
class TvQuoteFeed implements Feed {
  private tv: TvFeed;
  private symbols = new Set<string>();
  private lastMessageAt: number | null = null;

  constructor(tv: TvFeed, onTick: OnTick) {
    this.tv = tv;
    tv.onQuote((symbol, _quote, changed) => {
      if (!this.symbols.has(symbol) || typeof changed.lp !== 'number' || !isFinite(changed.lp)) return;
      const now = Date.now();
      this.lastMessageAt = now;
      onTick(symbol, changed.lp, now);
    });
  }

  set(symbols: string[]): void {
    this.symbols = new Set(symbols);
    this.tv.setQuotes('alerts', symbols);
  }

  live(symbol: string): boolean {
    return this.symbols.has(symbol) && this.tv.quoteLive(symbol);
  }

  last(symbol: string): { price: number; time: number } | null {
    const q = this.tv.quote(symbol);
    return q && typeof q.lp === 'number' ? { price: q.lp, time: typeof q.__at === 'number' ? q.__at : Date.now() } : null;
  }

  status(): FeedStatus {
    const s = this.tv.status();
    return { name: 'TradingView', kind: 'socket', connected: s.connected, symbols: this.symbols.size, lastMessageAt: this.lastMessageAt, connects: s.greeted };
  }
}

// ---------------------------------------------------------------------------

interface FeedsOptions {
  onTick: OnTick;
  log: (line: string) => void;
  alpacaKeys?: { keyId: string; secret: string } | null;
  /** TradingView's feed, when the service runs one. */
  tv?: TvFeed | null;
}

export class Feeds {
  private feeds: Record<string, Feed>;
  private hasAlpaca: boolean;
  private hasTv: boolean;
  /** Spreads ride on their legs' feeds: every price of a leg is also a new value of the spread. */
  private spreads: SpreadRouter;

  constructor(options: FeedsOptions) {
    const { log } = options;
    this.spreads = new SpreadRouter(options.onTick, {
      last: (symbol) => this.plainLast(symbol),
      live: (symbol) => this.plainLive(symbol),
      unavailable: (symbol) => this.plainUnavailable(symbol),
    });
    const onTick: OnTick = (symbol, price, time) => this.spreads.tick(symbol, price, time);
    this.hasAlpaca = !!options.alpacaKeys;
    this.feeds = {
      binance: new CandleSocketFeed(binance, onTick, log),
      hyperliquid: new CandleSocketFeed(hyperliquid, onTick, log),
      'bybit-spot': new CandleSocketFeed(bybit('spot'), onTick, log),
      'bybit-linear': new CandleSocketFeed(bybit('linear'), onTick, log),
      okx: new CandleSocketFeed(okx, onTick, log),
      dex: new PollFeed(dexscreener, onTick, log),
    };
    if (options.alpacaKeys) this.feeds.alpaca = new PollFeed(alpaca(options.alpacaKeys.keyId, options.alpacaKeys.secret), onTick, log);
    this.hasTv = !!options.tv && options.tv.enabled();
    if (options.tv && this.hasTv) this.feeds.tv = new TvQuoteFeed(options.tv, onTick);
  }

  /** The feed that prices a symbol, or null when the box has none for it. */
  private keyOf(symbol: string): string | null {
    const source = alertSourceOf(symbol);
    if (source === 'bybit') return `bybit-${bybitMarket(symbol).category}`;
    if (source === 'alpaca') return this.hasAlpaca ? 'alpaca' : null;
    if (source === 'tv') return this.hasTv ? 'tv' : null;
    return source;
  }

  private plainUnavailable(symbol: string): string | null {
    if (this.keyOf(symbol) !== null) return null;
    return alertSourceOf(symbol) === 'tv' ? "TradingView's feed is switched off on this service." : 'Alpaca stocks need API keys on the box (APCA_API_KEY_ID, APCA_API_SECRET_KEY).';
  }

  private plainLive(symbol: string): boolean {
    const key = this.keyOf(symbol);
    return key !== null && this.feeds[key].live(symbol);
  }

  private plainLast(symbol: string): { price: number; time: number } | null {
    const key = this.keyOf(symbol);
    return key === null ? null : this.feeds[key].last(symbol);
  }

  /** Why a symbol cannot be watched, or null. */
  unavailable(symbol: string): string | null {
    return this.spreads.isSpread(symbol) ? this.spreads.unavailable(symbol) : this.plainUnavailable(symbol);
  }

  /** The symbols to watch from now on: every feed adds and drops its own. A spread is watched through its legs. */
  setSymbols(symbols: string[]): void {
    const by = new Map<string, string[]>(Object.keys(this.feeds).map((k) => [k, []]));
    for (const symbol of this.spreads.set(symbols)) {
      const key = this.keyOf(symbol);
      if (key) by.get(key)?.push(symbol);
    }
    for (const [key, list] of by) this.feeds[key].set(list);
  }

  live(symbol: string): boolean {
    return this.spreads.isSpread(symbol) ? this.spreads.live(symbol) : this.plainLive(symbol);
  }

  last(symbol: string): { price: number; time: number } | null {
    return this.spreads.isSpread(symbol) ? this.spreads.last(symbol) : this.plainLast(symbol);
  }

  status(): FeedStatus[] {
    return Object.values(this.feeds).map((f) => f.status());
  }
}
