import type { KLineBar } from './binance';
import { decimalsOf } from '../lib/format';
import { cached, netJson } from './net';
import { TopicSocket } from './topicSocket';

/**
 * Bybit v5 public market data, straight from the browser: spot and USDT / USDC perpetuals.
 * REST (`api.bybit.com`, at most 120 requests a minute through services/net.ts) for history and the symbol list;
 * the public WebSockets for live bars and quotes.
 *
 * Symbols are TradingView's: BYBIT:BTCUSDT (spot), BYBIT:BTCUSDT.P (USDT perpetual), BYBIT:BTCUSDC.P (USDC
 * perpetual, Bybit's own name is BTCPERP).
 */

const REST = 'https://api.bybit.com';

export const BYBIT_INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w', '1M'];
const INTERVAL_CODE: Record<string, string> = {
  '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '2h': '120', '4h': '240', '6h': '360', '12h': '720',
  '1d': 'D', '1w': 'W', '1M': 'M',
};

// Longest first, so "USDT" wins over "USD".
const SPOT_QUOTES = ['USDT', 'USDC', 'USDE', 'USD1', 'USDQ', 'USDR', 'EUR', 'BRL', 'PLN', 'TRY', 'BRZ', 'DAI', 'BTC', 'ETH', 'SOL', 'MNT', 'USD'].sort(
  (a, b) => b.length - a.length
);

interface BybitMarket {
  /** TradingView ticker: "BTCUSDT", "BTCUSDT.P". */
  ticker: string;
  category: 'spot' | 'linear';
  /** Bybit's symbol: "BTCUSDT", "BTCPERP". */
  symbol: string;
  base: string;
  quote: string;
}

/** "BTCUSDT.P" -> linear BTCUSDT; "BTCUSDC.P" -> linear BTCPERP; "BTCUSDT" -> spot. */
export function parseBybitTicker(ticker: string): BybitMarket {
  const perp = ticker.endsWith('.P');
  const pair = perp ? ticker.slice(0, -2) : ticker;
  let base = pair;
  let quote = '';
  for (const q of perp ? ['USDT', 'USDC'] : SPOT_QUOTES) {
    if (pair.length > q.length && pair.endsWith(q)) {
      base = pair.slice(0, -q.length);
      quote = q;
      break;
    }
  }
  const symbol = perp && quote === 'USDC' ? `${base}PERP` : pair;
  return { ticker, category: perp ? 'linear' : 'spot', symbol, base, quote };
}

interface BybitListing {
  ticker: string;
  base: string;
  quote: string;
  kind: 'spot' | 'perp';
  last: number;
  volumeUsd: number;
}

type TickerRow = [string, number, number];

/** Every spot pair and perpetual with last price and 24h turnover (two requests, at most every 10 minutes). */
export function getBybitUniverse(): Promise<BybitListing[]> {
  return cached<{ spot: TickerRow[]; linear: TickerRow[] }>('bybit-universe', 10 * 60 * 1000, async () => {
    const rows = async (category: string): Promise<TickerRow[]> => {
      const res = await netJson<any>('bybit', `${REST}/v5/market/tickers?category=${category}`);
      const list: any[] = res?.result?.list ?? [];
      return list.map((t) => [String(t.symbol), parseFloat(t.lastPrice), parseFloat(t.turnover24h)] as TickerRow).filter((t) => t[1] > 0);
    };
    return { spot: await rows('spot'), linear: await rows('linear') };
  }).then(listings);
}

function listings(data: { spot: TickerRow[]; linear: TickerRow[] }): BybitListing[] {
  const out: BybitListing[] = [];
  for (const [symbol, last, turnover] of data.spot) {
    const m = parseBybitTicker(symbol);
    if (!m.quote) continue;
    out.push({ ticker: symbol, base: m.base, quote: m.quote, kind: 'spot', last, volumeUsd: m.quote.startsWith('USD') ? turnover : 0 });
  }
  for (const [symbol, last, turnover] of data.linear) {
    // Dated futures (BTCUSDT-26DEC25, BTC-26DEC25) are not perpetuals.
    if (symbol.includes('-')) continue;
    if (symbol.endsWith('PERP')) {
      const base = symbol.slice(0, -4);
      out.push({ ticker: `${base}USDC.P`, base, quote: 'USDC', kind: 'perp', last, volumeUsd: turnover });
    } else if (symbol.endsWith('USDT')) {
      out.push({ ticker: `${symbol}.P`, base: symbol.slice(0, -4), quote: 'USDT', kind: 'perp', last, volumeUsd: turnover });
    }
  }
  return out;
}

function parseRow(row: string[]): KLineBar {
  return {
    timestamp: Number(row[0]),
    open: parseFloat(row[1]),
    high: parseFloat(row[2]),
    low: parseFloat(row[3]),
    close: parseFloat(row[4]),
    volume: parseFloat(row[5]),
    turnover: parseFloat(row[6]),
  };
}

/** Candles ending at `endTime` (default now), newest `limit` bars, oldest first. 1000 per request. */
export async function fetchBybitCandles(
  ticker: string,
  interval: string,
  opts: { endTime?: number; limit?: number } = {}
): Promise<{ bars: KLineBar[]; precision: number; hasMore: boolean }> {
  const market = parseBybitTicker(ticker);
  const code = INTERVAL_CODE[interval];
  if (!code) throw new Error(`Bybit has no ${interval} candles.`);
  let remaining = Math.max(1, Math.min(opts.limit ?? 1000, 5000));
  let cursor = opts.endTime;
  let precision = 0;
  let hasMore = true;
  const bars: KLineBar[] = [];
  while (remaining > 0) {
    const take = Math.min(1000, remaining);
    let url = `${REST}/v5/market/kline?category=${market.category}&symbol=${encodeURIComponent(market.symbol)}&interval=${code}&limit=${take}`;
    if (cursor) url += `&end=${Math.floor(cursor)}`;
    const res = await netJson<any>('bybit', url);
    if (res?.retCode !== 0) throw new Error(`Bybit: ${res?.retMsg || 'request refused'} (${ticker} ${interval})`);
    const list: string[][] = res.result?.list ?? [];
    if (list.length === 0) {
      hasMore = false;
      break;
    }
    const page: KLineBar[] = [];
    for (let i = list.length - 1; i >= 0; i--) {
      const row = list[i];
      page.push(parseRow(row));
      const p = Math.max(decimalsOf(row[1]), decimalsOf(row[2]), decimalsOf(row[3]), decimalsOf(row[4]));
      if (p > precision) precision = p;
    }
    bars.unshift(...page);
    remaining -= page.length;
    if (list.length < take) {
      hasMore = false;
      break;
    }
    cursor = page[0].timestamp - 1;
  }
  return { bars, precision, hasMore };
}

const protocol = (category: 'spot' | 'linear') => ({
  name: `Bybit ${category}`,
  url: `wss://stream.bybit.com/v5/public/${category}`,
  subscribe: (topics: string[]) => [{ op: 'subscribe', args: topics }],
  unsubscribe: (topics: string[]) => [{ op: 'unsubscribe', args: topics }],
  route: (msg: any) => (msg && typeof msg.topic === 'string' ? [{ topic: msg.topic, data: msg }] : null),
  ping: { everyMs: 20000, payload: { op: 'ping' } },
  batch: 10,
});

const bybitStreams = { spot: new TopicSocket(protocol('spot')), linear: new TopicSocket(protocol('linear')) };

/** Live candle for one market and interval. */
export function subscribeBybitCandle(ticker: string, interval: string, onBar: (bar: KLineBar) => void): () => void {
  const market = parseBybitTicker(ticker);
  const code = INTERVAL_CODE[interval];
  if (!code) return () => undefined;
  return bybitStreams[market.category].subscribe(`kline.${code}.${market.symbol}`, (msg) => {
    for (const k of msg.data ?? []) {
      const bar: KLineBar = {
        timestamp: Number(k.start),
        open: parseFloat(k.open),
        high: parseFloat(k.high),
        low: parseFloat(k.low),
        close: parseFloat(k.close),
        volume: parseFloat(k.volume),
        turnover: parseFloat(k.turnover),
        closeTime: Number(k.end),
      };
      if (bar.timestamp > 0 && isFinite(bar.close)) onBar(bar);
    }
  });
}

export interface BybitTicker {
  lastPrice: string;
  prevPrice24h: string;
  highPrice24h: string;
  lowPrice24h: string;
  turnover24h: string;
  markPrice?: string;
  indexPrice?: string;
  fundingRate?: string;
  fundingIntervalHour?: string;
  openInterestValue?: string;
}

/** Live 24h ticker. Perpetuals send a snapshot and then only the fields that changed: they are merged here. */
export function subscribeBybitTicker(ticker: string, onTicker: (t: BybitTicker) => void): () => void {
  const market = parseBybitTicker(ticker);
  let state: Record<string, string> = {};
  return bybitStreams[market.category].subscribe(`tickers.${market.symbol}`, (msg) => {
    if (!msg.data) return;
    state = msg.type === 'snapshot' ? { ...msg.data } : { ...state, ...msg.data };
    if (state.lastPrice) onTicker(state as unknown as BybitTicker);
  });
}
