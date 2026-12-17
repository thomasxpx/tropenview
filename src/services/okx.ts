import type { KLineBar } from './binance';
import { decimalsOf } from '../lib/format';
import { cached, netJson } from './net';
import { TopicSocket } from './topicSocket';

/**
 * OKX v5 public market data, straight from the browser: spot and perpetual swaps.
 * REST (`www.okx.com`, at most 120 requests a minute through services/net.ts) for history and the symbol list;
 * the public WebSocket for quotes and the business WebSocket for live candles.
 *
 * A symbol id carries OKX's instrument id (OKX:BTC-USDT, OKX:BTC-USDT-SWAP); the ticker shown is TradingView's
 * (BTCUSDT, BTCUSDT.P).
 */

const REST = 'https://www.okx.com';

export const OKX_INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '3d', '1w', '1M'];
// From 6 hours up OKX opens its default candles at Hong Kong midnight: the "utc" bars open at 00:00 UTC like every other source.
const BAR: Record<string, string> = {
  '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '2h': '2H', '4h': '4H', '6h': '6Hutc', '12h': '12Hutc',
  '1d': '1Dutc', '3d': '3Dutc', '1w': '1Wutc', '1M': '1Mutc',
};

interface OkxInstrument {
  instId: string;
  ticker: string;
  base: string;
  quote: string;
  kind: 'spot' | 'perp';
}

/** "BTC-USDT" -> spot BTCUSDT; "BTC-USDT-SWAP" -> perpetual BTCUSDT.P. */
export function parseOkxInstId(instId: string): OkxInstrument {
  const parts = instId.split('-');
  const perp = parts[2] === 'SWAP';
  const base = parts[0] ?? instId;
  const quote = parts[1] ?? '';
  return { instId, ticker: `${base}${quote}${perp ? '.P' : ''}`, base, quote, kind: perp ? 'perp' : 'spot' };
}

interface OkxListing extends OkxInstrument {
  last: number;
  volumeUsd: number;
}

type TickerRow = [string, number, number];

/** Every spot pair and perpetual swap with last price and 24h volume (two requests, at most every 10 minutes). */
export function getOkxUniverse(): Promise<OkxListing[]> {
  return cached<TickerRow[]>('okx-universe', 10 * 60 * 1000, async () => {
    const out: TickerRow[] = [];
    for (const type of ['SPOT', 'SWAP']) {
      const res = await netJson<any>('okx', `${REST}/api/v5/market/tickers?instType=${type}`);
      if (res?.code !== '0') throw new Error(`OKX: ${res?.msg || 'request refused'}`);
      for (const t of res.data ?? []) {
        const last = parseFloat(t.last);
        if (!(last > 0)) continue;
        // Spot reports the 24h volume in the quote currency, a swap in the base coin.
        const volume = parseFloat(t.volCcy24h) * (type === 'SWAP' ? last : 1);
        out.push([String(t.instId), last, isFinite(volume) ? Math.round(volume) : 0]);
      }
    }
    return out;
  }).then(listings);
}

function listings(rows: TickerRow[]): OkxListing[] {
  const out: OkxListing[] = [];
  for (const [instId, last, volume] of rows) {
    const inst = parseOkxInstId(instId);
    if (!inst.quote) continue;
    // A coin-margined swap (BTC-USD-SWAP) counts its volume in contracts: leave it unranked.
    const usd = inst.quote.startsWith('USD') && !(inst.kind === 'perp' && inst.quote === 'USD') ? volume : 0;
    out.push({ ...inst, last, volumeUsd: usd });
  }
  return out;
}

function parseRow(row: string[], perp: boolean): KLineBar {
  return {
    timestamp: Number(row[0]),
    open: parseFloat(row[1]),
    high: parseFloat(row[2]),
    low: parseFloat(row[3]),
    close: parseFloat(row[4]),
    // A swap's first volume is in contracts, the second in the base coin.
    volume: parseFloat(perp ? row[6] : row[5]),
    turnover: parseFloat(row[7]),
  };
}

/**
 * Candles ending at `endTime` (default now), newest `limit` bars, oldest first. OKX serves 300 per request:
 * `candles` for the latest 1440, `history-candles` for everything older.
 */
export async function fetchOkxCandles(
  instId: string,
  interval: string,
  opts: { endTime?: number; limit?: number } = {}
): Promise<{ bars: KLineBar[]; precision: number; hasMore: boolean }> {
  const bar = BAR[interval];
  if (!bar) throw new Error(`OKX has no ${interval} candles.`);
  const perp = instId.endsWith('-SWAP');
  let remaining = Math.max(1, Math.min(opts.limit ?? 1000, 3000));
  let cursor = opts.endTime !== undefined ? Math.floor(opts.endTime) + 1 : undefined;
  let endpoint = cursor === undefined ? 'candles' : 'history-candles';
  let precision = 0;
  let hasMore = true;
  const bars: KLineBar[] = [];
  while (remaining > 0) {
    const take = Math.min(300, remaining);
    let url = `${REST}/api/v5/market/${endpoint}?instId=${encodeURIComponent(instId)}&bar=${bar}&limit=${take}`;
    if (cursor !== undefined) url += `&after=${cursor}`;
    const res = await netJson<any>('okx', url);
    if (res?.code !== '0') throw new Error(`OKX: ${res?.msg || 'request refused'} (${instId} ${interval})`);
    const list: string[][] = res.data ?? [];
    if (list.length === 0) {
      // The recent window is used up: the rest comes from the history endpoint.
      if (endpoint === 'candles' && bars.length > 0) {
        endpoint = 'history-candles';
        continue;
      }
      hasMore = false;
      break;
    }
    const page: KLineBar[] = [];
    for (let i = list.length - 1; i >= 0; i--) {
      const row = list[i];
      page.push(parseRow(row, perp));
      const p = Math.max(decimalsOf(row[1]), decimalsOf(row[2]), decimalsOf(row[3]), decimalsOf(row[4]));
      if (p > precision) precision = p;
    }
    bars.unshift(...page);
    remaining -= page.length;
    cursor = page[0].timestamp;
    if (list.length < take) {
      if (endpoint === 'candles') endpoint = 'history-candles';
      else {
        hasMore = false;
        break;
      }
    }
  }
  return { bars, precision, hasMore };
}

const protocol = (path: 'public' | 'business') => ({
  name: `OKX ${path}`,
  url: `wss://ws.okx.com/ws/v5/${path}`,
  subscribe: (topics: string[]) => [{ op: 'subscribe', args: topics.map(argOf) }],
  unsubscribe: (topics: string[]) => [{ op: 'unsubscribe', args: topics.map(argOf) }],
  route: (msg: any) => (msg?.arg && Array.isArray(msg.data) ? [{ topic: `${msg.arg.channel}:${msg.arg.instId}`, data: msg.data }] : null),
  // OKX closes a socket that is silent for 30 s; the ping is the text "ping".
  ping: { everyMs: 20000, payload: 'ping' },
  batch: 50,
});

function argOf(topic: string): { channel: string; instId: string } {
  const cut = topic.indexOf(':');
  return { channel: topic.slice(0, cut), instId: topic.slice(cut + 1) };
}

const okxStreams = { public: new TopicSocket(protocol('public')), business: new TopicSocket(protocol('business')) };

/** Live candle for one instrument and interval (business socket). */
export function subscribeOkxCandle(instId: string, interval: string, onBar: (bar: KLineBar) => void): () => void {
  const bar = BAR[interval];
  if (!bar) return () => undefined;
  const perp = instId.endsWith('-SWAP');
  return okxStreams.business.subscribe(`candle${bar}:${instId}`, (rows: string[][]) => {
    for (const row of rows) {
      const parsed = parseRow(row, perp);
      if (parsed.timestamp > 0 && isFinite(parsed.close)) onBar(parsed);
    }
  });
}

export interface OkxTicker {
  last: string;
  open24h: string;
  high24h: string;
  low24h: string;
  volCcy24h: string;
}

/** Live 24h ticker (public socket). */
export function subscribeOkxTicker(instId: string, onTicker: (t: OkxTicker) => void): () => void {
  return okxStreams.public.subscribe(`tickers:${instId}`, (rows: OkxTicker[]) => {
    const t = rows[rows.length - 1];
    if (t && t.last) onTicker(t);
  });
}
