import { decimalsOf } from '../lib/format';
import { intervalMs } from '../lib/intervals';
import { cached, netFetch } from './net';

export interface KLineBar {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover?: number;
  /** Taker buy volume (Binance only). Missing on sources without it. */
  takerBuyVolume?: number;
  /** Last millisecond of the bar, when the exchange reports it. */
  closeTime?: number;
  [key: string]: unknown;
}

export interface WatchlistTicker {
  symbol: string;
  name: string;
  price: number;
  change24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
}

/** Raw 24h ticker, numbers kept as the exchange's strings where precision matters. */
export interface BinanceTicker {
  symbol: string;
  lastPrice: string;
  openPrice: string;
  highPrice: string;
  lowPrice: string;
  priceChange: string;
  priceChangePercent: string;
  quoteVolume: string;
  volume: string;
  bidPrice?: string;
  askPrice?: string;
}

interface BinanceMiniTicker {
  symbol: string;
  lastPrice: number;
  openPrice: number;
  quoteVolume: number;
}

const POPULAR_SYMBOLS = [
  { symbol: 'BTCUSDT', name: 'Bitcoin' },
  { symbol: 'ETHUSDT', name: 'Ethereum' },
  { symbol: 'SOLUSDT', name: 'Solana' },
  { symbol: 'BNBUSDT', name: 'BNB' },
  { symbol: 'XRPUSDT', name: 'XRP' },
  { symbol: 'DOGEUSDT', name: 'Dogecoin' },
  { symbol: 'ADAUSDT', name: 'Cardano' },
  { symbol: 'AVAXUSDT', name: 'Avalanche' },
  { symbol: 'NEARUSDT', name: 'NEAR Protocol' },
  { symbol: 'SUIUSDT', name: 'Sui' },
  { symbol: 'PEPEUSDT', name: 'Pepe' },
  { symbol: 'LINKUSDT', name: 'Chainlink' },
];

export const BINANCE_INTERVALS = [
  '1s', '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M',
];

const REST = 'https://api.binance.com';
const WS_URL = 'wss://stream.binance.com:9443/stream';

type StreamHandler = (data: any) => void;

/**
 * One shared WebSocket for every Binance stream the app needs (klines, trades,
 * tickers). Streams are added and removed with SUBSCRIBE / UNSUBSCRIBE, and
 * the socket reconnects with backoff and resubscribes on its own.
 */
class BinanceStream {
  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<StreamHandler>>();
  private subscribed = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private retryMs = 1000;
  private msgId = 1;

  subscribe(stream: string, handler: StreamHandler): () => void {
    let set = this.handlers.get(stream);
    if (!set) {
      set = new Set();
      this.handlers.set(stream, set);
    }
    set.add(handler);
    this.scheduleFlush();
    return () => {
      const current = this.handlers.get(stream);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) this.handlers.delete(stream);
      this.scheduleFlush();
    };
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, 80);
  }

  private send(payload: unknown): void {
    try {
      this.ws?.send(JSON.stringify(payload));
    } catch (err) {
      console.warn('Binance stream send failed', err);
    }
  }

  private flush(): void {
    const wanted = new Set(this.handlers.keys());
    if (wanted.size === 0) {
      this.close();
      return;
    }
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
      if (this.reconnectTimer === null) this.connect();
      return;
    }
    if (ws.readyState !== WebSocket.OPEN) return;

    const add = [...wanted].filter((s) => !this.subscribed.has(s));
    const drop = [...this.subscribed].filter((s) => !wanted.has(s));
    for (let i = 0; i < add.length; i += 150) {
      const chunk = add.slice(i, i + 150);
      this.send({ method: 'SUBSCRIBE', params: chunk, id: this.msgId++ });
      chunk.forEach((s) => this.subscribed.add(s));
    }
    if (drop.length > 0) {
      this.send({ method: 'UNSUBSCRIBE', params: drop, id: this.msgId++ });
      drop.forEach((s) => this.subscribed.delete(s));
    }
  }

  private connect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    let ws: WebSocket;
    try {
      ws = new WebSocket(WS_URL);
    } catch (err) {
      console.warn('Binance stream connect failed', err);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.subscribed.clear();

    ws.onopen = () => {
      this.retryMs = 1000;
      this.flush();
    };
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string);
        if (msg && typeof msg.stream === 'string') {
          const set = this.handlers.get(msg.stream);
          if (set) set.forEach((h) => h(msg.data));
        }
      } catch (err) {
        console.warn('Binance stream parse error', err);
      }
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.subscribed.clear();
      if (this.handlers.size > 0) this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 30000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.handlers.size > 0) this.connect();
    }, wait);
  }

  private close(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    this.subscribed.clear();
    if (ws) {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    }
  }
}

export const binanceStream = new BinanceStream();

interface ChannelEntry {
  close: () => void;
  setActiveBar?: (bar: KLineBar) => void;
}

function parseKlineRow(item: any[]): KLineBar {
  return {
    timestamp: item[0],
    open: parseFloat(item[1]),
    high: parseFloat(item[2]),
    low: parseFloat(item[3]),
    close: parseFloat(item[4]),
    volume: parseFloat(item[5]),
    closeTime: item[6],
    turnover: parseFloat(item[7]),
    takerBuyVolume: parseFloat(item[9]),
  };
}

function rowPrecision(item: any[]): number {
  return Math.max(decimalsOf(item[1]), decimalsOf(item[2]), decimalsOf(item[3]), decimalsOf(item[4]));
}

export class BinanceService {
  private static channels = new Map<string, ChannelEntry>();

  /** Historical bars plus the price precision seen in the raw data. */
  static async fetchKlinesWithMeta(
    symbol: string,
    interval: string,
    limit = 1000,
    endTime?: number
  ): Promise<{ bars: KLineBar[]; precision: number }> {
    const bars: KLineBar[] = [];
    let precision = 0;
    let cursor = endTime;
    let remaining = Math.max(1, limit);

    while (remaining > 0) {
      const take = Math.min(1000, remaining);
      let url = `${REST}/api/v3/klines?symbol=${encodeURIComponent(symbol.toUpperCase())}&interval=${interval}&limit=${take}`;
      if (cursor) url += `&endTime=${cursor}`;
      // Request weight 2 (Binance spot API, klines).
      const response = await netFetch('binance', url, undefined, { weight: 2 });
      if (!response.ok) {
        throw new Error(`Binance returned ${response.status} for ${symbol} ${interval}`);
      }
      const raw: any[][] = await response.json();
      if (!Array.isArray(raw) || raw.length === 0) break;
      const page: KLineBar[] = [];
      for (const item of raw) {
        page.push(parseKlineRow(item));
        const p = rowPrecision(item);
        if (p > precision) precision = p;
      }
      bars.unshift(...page);
      remaining -= page.length;
      if (page.length < take) break;
      cursor = page[0].timestamp - 1;
    }

    return { bars, precision };
  }

  /** Historical OHLCV bars. Returns [] on failure (older callers rely on that). */
  static async fetchKlines(symbol: string, interval: string, limit = 1000, endTime?: number): Promise<KLineBar[]> {
    try {
      const { bars } = await this.fetchKlinesWithMeta(symbol, interval, limit, endTime);
      return bars;
    } catch (error) {
      console.error('Error fetching Binance klines:', error);
      return [];
    }
  }

  /**
   * Live bar for one chart: the kline stream gives the official candle, the
   * aggTrade stream moves the close between kline pushes.
   */
  static subscribeKlines(
    channelId: string,
    symbol: string,
    interval: string,
    onBarUpdate: (bar: KLineBar) => void,
    initialBar?: KLineBar
  ): void {
    this.unsubscribe(channelId);

    const streamSymbol = symbol.toLowerCase();
    const ms = intervalMs(interval);
    let activeBar: KLineBar | null = initialBar ? { ...initialBar } : null;

    const offKline = binanceStream.subscribe(`${streamSymbol}@kline_${interval}`, (data) => {
      const k = data?.k;
      if (!k) return;
      activeBar = {
        timestamp: k.t,
        open: parseFloat(k.o),
        high: parseFloat(k.h),
        low: parseFloat(k.l),
        close: parseFloat(k.c),
        volume: parseFloat(k.v),
        closeTime: k.T,
        turnover: parseFloat(k.q),
        takerBuyVolume: parseFloat(k.V),
      };
      onBarUpdate({ ...activeBar });
    });

    const offTrade = binanceStream.subscribe(`${streamSymbol}@aggTrade`, (data) => {
      if (!data || data.e !== 'aggTrade') return;
      const price = parseFloat(data.p);
      const quantity = parseFloat(data.q);
      const isBuyerMaker = data.m;
      const tradeTime: number = data.T || Date.now();
      if (!isFinite(price)) return;

      const startsNewBar =
        activeBar !== null &&
        (activeBar.closeTime !== undefined ? tradeTime > activeBar.closeTime : tradeTime >= activeBar.timestamp + ms);

      if (activeBar === null || startsNewBar) {
        // A trade arrived before the next kline push: open the new candle ourselves.
        const start =
          activeBar && activeBar.closeTime !== undefined
            ? activeBar.closeTime + 1
            : Math.floor(tradeTime / ms) * ms;
        activeBar = {
          timestamp: start,
          open: price,
          high: price,
          low: price,
          close: price,
          volume: quantity,
          turnover: price * quantity,
          takerBuyVolume: isBuyerMaker ? 0 : quantity,
        };
      } else if (activeBar) {
        activeBar.close = price;
        if (price > activeBar.high) activeBar.high = price;
        if (price < activeBar.low) activeBar.low = price;
        activeBar.volume += quantity;
        activeBar.turnover = (activeBar.turnover || 0) + price * quantity;
        if (!isBuyerMaker) {
          activeBar.takerBuyVolume = (activeBar.takerBuyVolume || 0) + quantity;
        }
      }
      if (activeBar) onBarUpdate({ ...activeBar });
    });

    this.channels.set(channelId, {
      close: () => {
        offKline();
        offTrade();
      },
      setActiveBar: (bar) => {
        activeBar = { ...bar };
      },
    });
  }

  /** Tell the live stream which bar is currently forming (after a REST load). */
  static setActiveBar(channelId: string, bar: KLineBar): void {
    this.channels.get(channelId)?.setActiveBar?.(bar);
  }

  static unsubscribe(channelId: string): void {
    const entry = this.channels.get(channelId);
    if (!entry) return;
    try {
      entry.close();
    } catch {
      /* ignore */
    }
    this.channels.delete(channelId);
  }

  /** 24h tickers for specific symbols. Unknown symbols are skipped, not fatal. */
  static async fetchTickers(symbols: string[]): Promise<BinanceTicker[]> {
    const list = [...new Set(symbols.map((s) => s.toUpperCase()))];
    if (list.length === 0) return [];
    try {
      const url = `${REST}/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(list))}`;
      // Weight by the number of symbols: 2 up to 20, 40 up to 100, 80 above.
      const response = await netFetch('binance', url, undefined, { weight: list.length <= 20 ? 2 : list.length <= 100 ? 40 : 80 });
      if (response.ok) return (await response.json()) as BinanceTicker[];
      if (response.status !== 400 || list.length === 1) return [];
    } catch (err) {
      console.warn('Binance ticker request failed', err);
      return [];
    }
    // One invalid symbol fails the whole batch: ask one by one (weight 2 each; the socket fills in the rest).
    const out: BinanceTicker[] = [];
    for (const symbol of list.slice(0, 40)) {
      try {
        const response = await netFetch('binance', `${REST}/api/v3/ticker/24hr?symbol=${encodeURIComponent(symbol)}`, undefined, { weight: 2 });
        if (response.ok) out.push((await response.json()) as BinanceTicker);
      } catch {
        // A paused host answers nothing more: stop asking.
        break;
      }
    }
    return out;
  }

  /**
   * Every Binance spot symbol that traded in the last 24 hours, with last price and quote volume. One request of
   * weight 80, at most every 10 minutes; the copy in localStorage serves reloads.
   */
  static fetchUniverse(): Promise<BinanceMiniTicker[]> {
    return cached<Array<[string, number, number, number]>>('binance-universe', 10 * 60 * 1000, async () => {
      const response = await netFetch('binance', `${REST}/api/v3/ticker/24hr?type=MINI`, undefined, { weight: 80 });
      if (!response.ok) throw new Error(`Binance returned ${response.status}`);
      const raw: any[] = await response.json();
      const rows: Array<[string, number, number, number]> = [];
      for (const d of raw) {
        const quoteVolume = parseFloat(d.quoteVolume);
        const lastPrice = parseFloat(d.lastPrice);
        // A pair without a trade today stays in, with no volume: Binance still serves the history of a pair it
        // has delisted (XMRUSDT), and a spread may name it. The symbol search lists the traded ones only.
        if (!(lastPrice > 0)) continue;
        rows.push([d.symbol, lastPrice, parseFloat(d.openPrice), quoteVolume > 0 ? quoteVolume : 0]);
      }
      return rows;
    }).then((rows) => rows.map(([symbol, lastPrice, openPrice, quoteVolume]) => ({ symbol, lastPrice, openPrice, quoteVolume })));
  }

  /**
   * Live prices for POPULAR_SYMBOLS (used by the setup guard). Each symbol
   * keeps its last known values, so a quiet second never resets a price to 0.
   */
  static subscribeWatchlist(channelId: string, onTickersUpdate: (tickers: WatchlistTicker[]) => void): void {
    this.unsubscribe(channelId);
    const state = new Map<string, WatchlistTicker>();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const emit = () => {
      timer = null;
      const list = POPULAR_SYMBOLS.map((s) => state.get(s.symbol)).filter((t): t is WatchlistTicker => !!t);
      if (list.length > 0) onTickersUpdate(list);
    };

    const offs = POPULAR_SYMBOLS.map((s) =>
      binanceStream.subscribe(`${s.symbol.toLowerCase()}@miniTicker`, (item) => {
        if (!item) return;
        const price = parseFloat(item.c);
        const open = parseFloat(item.o);
        if (!isFinite(price) || price <= 0) return;
        state.set(s.symbol, {
          symbol: s.symbol,
          name: s.name,
          price,
          change24h: open > 0 ? parseFloat((((price - open) / open) * 100).toFixed(2)) : 0,
          high24h: parseFloat(item.h),
          low24h: parseFloat(item.l),
          volume24h: parseFloat(item.q),
        });
        if (timer === null) timer = setTimeout(emit, 500);
      })
    );

    this.channels.set(channelId, {
      close: () => {
        offs.forEach((off) => off());
        if (timer !== null) clearTimeout(timer);
      },
    });
  }

  /** 24h snapshot for POPULAR_SYMBOLS. Symbols without data are left out. */
  static async fetch24hTickers(): Promise<WatchlistTicker[]> {
    const tickers = await this.fetchTickers(POPULAR_SYMBOLS.map((s) => s.symbol));
    const bySymbol = new Map(tickers.map((t) => [t.symbol, t]));
    const out: WatchlistTicker[] = [];
    for (const s of POPULAR_SYMBOLS) {
      const item = bySymbol.get(s.symbol);
      if (!item) continue;
      out.push({
        symbol: s.symbol,
        name: s.name,
        price: parseFloat(item.lastPrice),
        change24h: parseFloat(item.priceChangePercent),
        high24h: parseFloat(item.highPrice),
        low24h: parseFloat(item.lowPrice),
        volume24h: parseFloat(item.quoteVolume),
      });
    }
    return out;
  }
}
