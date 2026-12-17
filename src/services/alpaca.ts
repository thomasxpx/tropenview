import type { KLineBar } from './binance';
import { intervalMs, parseInterval } from '../lib/intervals';
import { Store, useStore } from '../lib/store';
import { netRequest } from './net';
import { TopicSocket } from './topicSocket';

/**
 * US stocks and ETFs from Alpaca's market data API v2 (`data.alpaca.markets`, IEX feed of the free plan).
 *
 * Alpaca needs an API key pair. The user enters it in the symbol search's Sources view; it is kept only in this
 * browser's localStorage and sent only to Alpaca. Without keys the source is off: no stock from Alpaca is listed
 * and no request is made.
 *
 * Bars are shown as TradingView shows US stocks: the regular session only (09:30 to 16:00 New York), intraday bars
 * counted from the open (a 1 hour bar runs 09:30 to 10:30), daily bars on the session's date. Volume is IEX's own,
 * a few percent of the consolidated tape.
 *
 * REST: at most 100 requests a minute through services/net.ts (the plan allows 200). Live: one WebSocket (the free
 * plan allows a single connection and 30 symbols); while it is down the watched symbols are read from the
 * snapshot endpoint every 15 s, only while the tab is visible.
 */

const DATA = 'https://data.alpaca.markets';
const WS_URL = 'wss://stream.data.alpaca.markets/v2/iex';
const KEYS_KEY = 'openview_alpaca_keys_v1';
/** Symbols on the socket (the free plan's limit is 30). */
const MAX_STREAM_SYMBOLS = 28;

interface AlpacaKeys {
  keyId: string;
  secret: string;
}

function readKeys(): AlpacaKeys | null {
  try {
    const raw = localStorage.getItem(KEYS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.keyId === 'string' && typeof parsed.secret === 'string' && parsed.keyId && parsed.secret ? parsed : null;
  } catch {
    return null;
  }
}

const keyStore = new Store<AlpacaKeys | null>(readKeys());

export function useAlpacaKeys(): AlpacaKeys | null {
  return useStore(keyStore);
}

export function alpacaEnabled(): boolean {
  return keyStore.get() !== null;
}

/** localStorage changed under the page (the keys were entered or removed in another browser of the account). */
export function reloadAlpacaKeys(): void {
  const next = readKeys();
  const now = keyStore.get();
  if (next?.keyId === now?.keyId && next?.secret === now?.secret) return;
  keyStore.set(next);
  snapshots.clear();
  alpacaStream.reset();
}

export function setAlpacaKeys(keys: AlpacaKeys | null): void {
  try {
    if (keys) localStorage.setItem(KEYS_KEY, JSON.stringify(keys));
    else localStorage.removeItem(KEYS_KEY);
  } catch {
    /* kept for this session only */
  }
  keyStore.set(keys);
  snapshots.clear();
  alpacaStream.reset();
}

async function alpacaGet<T>(path: string, keys: AlpacaKeys | null = keyStore.get()): Promise<T> {
  if (!keys) throw new Error('Stocks need Alpaca API keys: add them in the symbol search, under Sources.');
  // The key headers make the browser send a preflight before each new URL: a request counts twice in the budget.
  const { response } = await netRequest(
    'alpaca',
    `${DATA}${path}`,
    { headers: { 'APCA-API-KEY-ID': keys.keyId, 'APCA-API-SECRET-KEY': keys.secret } },
    { weight: 2 }
  );
  if (response.status === 401 || response.status === 403) throw new Error('Alpaca refused the API keys. Check them in the symbol search, under Sources.');
  if (response.status === 404 || response.status === 422) throw new Error('Alpaca has no data for this symbol.');
  if (!response.ok) throw new Error(`Alpaca returned ${response.status}`);
  return (await response.json()) as T;
}

/** One small request with the keys: tells a typo before the keys are saved. */
export async function testAlpacaKeys(keys: AlpacaKeys): Promise<void> {
  await alpacaGet<unknown>('/v2/stocks/snapshots?symbols=AAPL&feed=iex', keys);
}

// ---------------------------------------------------------------------------
// The listing (ticker, name, exchange, logo), generated from TradingView's screener
// ---------------------------------------------------------------------------

interface UsStock {
  ticker: string;
  name: string;
  /** NASDAQ, NYSE or AMEX (TradingView's code for NYSE Arca and NYSE American). */
  exchange: string;
  logoId: string;
  kind: 'stock' | 'fund';
  /** Position in the screener's order (market capitalisation, then funds by turnover). */
  rank: number;
}

let stockTable: Map<string, UsStock> | null = null;
let stockFlight: Promise<Map<string, UsStock>> | null = null;
/** Bumped when the listing has loaded, so names and exchanges appear where a stock is already shown. */
export const usStocksVersion = new Store<number>(0);

/** The listing is 250 KB, so it is a chunk of its own, fetched when a stock is first needed. */
export function loadUsStocks(): Promise<Map<string, UsStock>> {
  if (stockTable) return Promise.resolve(stockTable);
  if (stockFlight) return stockFlight;
  stockFlight = import('../data/us-stocks.json').then((mod) => {
    const rows = (mod.default ?? mod) as unknown as Array<[string, string, string, string, string]>;
    const table = new Map<string, UsStock>();
    rows.forEach(([ticker, name, exchange, logoId, kind], rank) => table.set(ticker, { ticker, name, exchange, logoId, kind: kind === 'f' ? 'fund' : 'stock', rank }));
    stockTable = table;
    usStocksVersion.set((v) => v + 1);
    return table;
  });
  return stockFlight;
}

/**
 * The Alpaca ticker of one of TradingView's symbols (`NASDAQ:AAPL` to `AAPL`): a stock or fund of the listing under
 * the same exchange. Null without keys, for anything else, and until the listing has loaded.
 */
export function alpacaTickerOfTv(symbol: string): string | null {
  if (!keyStore.get()) return null;
  const at = symbol.indexOf(':');
  if (at <= 0) return null;
  const exchange = symbol.slice(0, at);
  if (exchange !== 'NASDAQ' && exchange !== 'NYSE' && exchange !== 'AMEX') return null;
  const stock = peekUsStock(symbol.slice(at + 1));
  return stock && stock.exchange === exchange ? stock.ticker : null;
}

export function peekUsStock(ticker: string): UsStock | null {
  if (!stockTable) {
    void loadUsStocks();
    return null;
  }
  return stockTable.get(ticker) ?? null;
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

const RTH_OPEN = 9 * 60 + 30;
const RTH_CLOSE = 16 * 60;
const nyClock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const offsetByDay = new Map<number, number>();

/** New York wall clock minus UTC at `ts`, in ms (one lookup per day: the offset only changes on a Sunday night). */
function nyOffset(ts: number): number {
  const day = Math.floor(ts / 86_400_000);
  const hit = offsetByDay.get(day);
  if (hit !== undefined) return hit;
  const noon = day * 86_400_000 + 17 * 3_600_000;
  const parts: Record<string, number> = {};
  for (const p of nyClock.formatToParts(new Date(noon))) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  const offset = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - noon;
  offsetByDay.set(day, offset);
  return offset;
}

/** Minutes since New York midnight, and whether it is a weekday. */
function nyMinute(ts: number): { minute: number; weekday: boolean; dayStart: number } {
  const local = ts + nyOffset(ts);
  const dayStart = Math.floor(local / 86_400_000) * 86_400_000;
  const dow = new Date(dayStart).getUTCDay();
  return { minute: Math.floor((local - dayStart) / 60_000), weekday: dow >= 1 && dow <= 5, dayStart };
}

function inRegularSession(ts: number): boolean {
  const { minute, weekday } = nyMinute(ts);
  return weekday && minute >= RTH_OPEN && minute < RTH_CLOSE;
}

/** Start of the intraday bar holding `ts`, counted from the 09:30 open. */
function sessionBarStart(ts: number, minutes: number): number {
  const { minute } = nyMinute(ts);
  const into = minute - RTH_OPEN;
  const aligned = Math.floor(ts / 60_000) * 60_000;
  return aligned - (into - Math.floor(into / minutes) * minutes) * 60_000;
}

/** A daily bar sits at 00:00 UTC of its session's date (New York's calendar). */
function sessionDate(ts: number): number {
  return nyMinute(ts).dayStart;
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

/**
 * Served as their own interval. 45 minutes and the hours are built here from 15 and 30 minute bars, because
 * Alpaca's own start on the clock hour, not at the open. A week comes from days (services/market.ts).
 */
export const ALPACA_INTERVALS = ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m', '1h', '2h', '3h', '4h', '1d', '1M'];

function timeframeOf(interval: string): { timeframe: string; minutes: number; group: number } | null {
  const p = parseInterval(interval);
  if (!p) return null;
  if (p.unit === 'd' && p.span === 1) return { timeframe: '1Day', minutes: 0, group: 1 };
  if (p.unit === 'M' && p.span === 1) return { timeframe: '1Month', minutes: 0, group: 1 };
  const minutes = p.unit === 'm' ? p.span : p.unit === 'h' ? p.span * 60 : 0;
  if (!minutes) return null;
  // 570 minutes (the open) is a multiple of these: Alpaca's own bars start on the open.
  if ([1, 2, 3, 5, 10, 15, 30].includes(minutes)) return { timeframe: `${minutes}Min`, minutes, group: 1 };
  if (minutes === 45) return { timeframe: '15Min', minutes, group: 3 };
  if (minutes % 60 === 0 && minutes <= 240) return { timeframe: '30Min', minutes, group: minutes / 30 };
  return null;
}

interface RawBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

function toBars(raw: RawBar[], plan: { minutes: number; group: number }, monthly: boolean): KLineBar[] {
  const out: KLineBar[] = [];
  for (const r of raw) {
    const ts = Date.parse(r.t);
    if (!isFinite(ts)) continue;
    if (plan.minutes === 0) {
      // Alpaca stamps a day at New York midnight (04:00 or 05:00 UTC): keep the date.
      const day = Date.parse(`${r.t.slice(0, monthly ? 7 : 10)}${monthly ? '-01' : ''}T00:00:00Z`);
      out.push({ timestamp: day, open: r.o, high: r.h, low: r.l, close: r.c, volume: r.v });
      continue;
    }
    if (!inRegularSession(ts)) continue;
    const start = plan.group === 1 ? ts : sessionBarStart(ts, plan.minutes);
    const last = out[out.length - 1];
    if (last && last.timestamp === start) {
      if (r.h > last.high) last.high = r.h;
      if (r.l < last.low) last.low = r.l;
      last.close = r.c;
      last.volume += r.v;
    } else if (!last || start > last.timestamp) {
      out.push({ timestamp: start, open: r.o, high: r.h, low: r.l, close: r.c, volume: r.v });
    }
  }
  return out;
}

const HISTORY_START = Date.UTC(2016, 0, 1);

/** Bars ending at `endTime` (default now), newest `limit` bars, oldest first. One request of up to 10 000 raw bars. */
export async function fetchAlpacaCandles(
  ticker: string,
  interval: string,
  opts: { endTime?: number; limit?: number } = {}
): Promise<{ bars: KLineBar[]; precision: number; hasMore: boolean }> {
  const plan = timeframeOf(interval);
  if (!plan) throw new Error(`Alpaca has no ${interval} bars.`);
  const limit = Math.max(1, Math.min(opts.limit ?? 1000, 5000));
  const end = opts.endTime ?? Date.now();
  const intraday = plan.minutes > 0;
  // The session is 6.5 of 24 hours on 5 of 7 days: reach back far enough for `limit` bars of it.
  const span = intraday ? limit * intervalMs(interval) * (24 / 6.5) * 1.4 * 1.2 + 5 * 86_400_000 : limit * intervalMs(interval) * 1.5 + 10 * 86_400_000;
  const start = Math.max(HISTORY_START, end - span);
  // Outside the session IEX still prints bars (04:00 to 20:00): ask for enough raw bars to be left with `limit`.
  const rawLimit = Math.min(10_000, intraday ? Math.ceil(limit * plan.group * 2.6) + 200 : limit);
  const query = `timeframe=${plan.timeframe}&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}&limit=${rawLimit}&adjustment=split&feed=iex&sort=desc`;
  const res = await alpacaGet<{ bars: RawBar[] | null }>(`/v2/stocks/${encodeURIComponent(ticker)}/bars?${query}`);
  const raw = (res.bars ?? []).slice().reverse();
  let bars = toBars(raw, plan, interval === '1M');
  // The oldest built bar may be cut off by the page: leave it to the next page.
  if (plan.group > 1 && raw.length >= rawLimit && bars.length > 1) bars = bars.slice(1);
  if (bars.length > limit) bars = bars.slice(bars.length - limit);
  let precision = 2;
  for (const b of bars) if (b.close < 1) precision = 4;
  return { bars, precision, hasMore: bars.length > 0 && start > HISTORY_START };
}

// ---------------------------------------------------------------------------
// Live: trades over the one socket
// ---------------------------------------------------------------------------

interface AlpacaTrade {
  T: 't';
  S: string;
  p: number;
  s: number;
  t: string;
}

const FATAL: Record<number, string> = {
  402: 'Alpaca refused the API keys.',
  406: 'Alpaca allows one live connection per account, and another tab or device holds it.',
};

const alpacaStream = new TopicSocket({
  name: 'Alpaca',
  url: () => (keyStore.get() ? WS_URL : null),
  subscribe: (topics) => [{ action: 'subscribe', trades: topics.map((t) => t.slice(2)) }],
  unsubscribe: (topics) => [{ action: 'unsubscribe', trades: topics.map((t) => t.slice(2)) }],
  route: (msg) => (Array.isArray(msg) ? msg.filter((m) => m && m.T === 't').map((m) => ({ topic: `t:${m.S}`, data: m })) : null),
  // The server greets with "connected", then wants the keys, then says "authenticated".
  handshake: {
    start: (send, msg) => {
      const keys = keyStore.get();
      if (keys && Array.isArray(msg) && msg.some((m) => m && m.T === 'success' && m.msg === 'connected')) {
        send({ action: 'auth', key: keys.keyId, secret: keys.secret });
      }
    },
    done: (msg) => (Array.isArray(msg) && msg.some((m) => m && m.T === 'success' && m.msg === 'authenticated') ? true : null),
  },
  // Bad keys and the connection limit are not retried: the socket stays closed until new keys are saved.
  fatal: (msg) => {
    if (!Array.isArray(msg)) return null;
    const err = msg.find((m) => m && m.T === 'error' && FATAL[m.code]);
    return err ? FATAL[err.code] : null;
  },
});

/** Symbols currently on the socket, so the 30 symbol limit of the free plan is never crossed. */
const streamed = new Map<string, number>();

function streamTrades(ticker: string, onTrade: (t: AlpacaTrade) => void, force: boolean): (() => void) | null {
  if (!streamed.has(ticker) && streamed.size >= (force ? 30 : MAX_STREAM_SYMBOLS)) return null;
  streamed.set(ticker, (streamed.get(ticker) ?? 0) + 1);
  const off = alpacaStream.subscribe(`t:${ticker}`, onTrade);
  return () => {
    off();
    const n = (streamed.get(ticker) ?? 1) - 1;
    if (n <= 0) streamed.delete(ticker);
    else streamed.set(ticker, n);
  };
}

/** The forming bar, built from IEX trades of the regular session. */
export function subscribeAlpacaCandle(ticker: string, interval: string, onBar: (bar: KLineBar) => void, initialBar?: KLineBar): () => void {
  const plan = timeframeOf(interval);
  if (!plan || !keyStore.get()) return () => undefined;
  let bar: KLineBar | null = initialBar ? { ...initialBar } : null;
  const monthly = interval === '1M';
  const apply = (price: number, size: number, ts: number) => {
    if (!(price > 0) || !inRegularSession(ts)) return;
    let start: number;
    if (plan.minutes > 0) start = sessionBarStart(ts, plan.minutes);
    else {
      const day = new Date(sessionDate(ts));
      start = monthly ? Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1) : day.getTime();
    }
    if (!bar || start > bar.timestamp) bar = { timestamp: start, open: price, high: price, low: price, close: price, volume: size };
    else if (start === bar.timestamp) {
      bar.close = price;
      if (price > bar.high) bar.high = price;
      if (price < bar.low) bar.low = price;
      bar.volume += size;
    } else return;
    onBar({ ...bar });
  };
  const offStream = streamTrades(ticker, (t) => apply(t.p, t.s, Date.parse(t.t)), true);
  // While the socket is down the snapshot poll moves the bar (price only).
  const offQuote = watchAlpacaQuote(ticker, (q) => {
    if (!alpacaStream.isConnected() && q.tradeAt) apply(q.price, 0, q.tradeAt);
  });
  return () => {
    offStream?.();
    offQuote();
  };
}

// ---------------------------------------------------------------------------
// Quotes: a snapshot when a symbol is first watched, then trades
// ---------------------------------------------------------------------------

export interface AlpacaQuote {
  price: number;
  prevClose: number | null;
  high: number | null;
  low: number | null;
  /** Today's IEX volume in shares. */
  volume: number | null;
  tradeAt: number;
  /** The time of the latest trade itself, ms; null when the price is a bar's close and no trade is known. */
  lastTradeAt: number | null;
}

const snapshots = new Map<string, AlpacaQuote>();
const quoteWatchers = new Map<string, Set<(q: AlpacaQuote) => void>>();
const quoteStreams = new Map<string, () => void>();
let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
let fallbackTimer: ReturnType<typeof setInterval> | null = null;
let lastSnapshotAt = 0;

async function loadSnapshots(tickers: string[]): Promise<void> {
  if (tickers.length === 0 || !keyStore.get()) return;
  lastSnapshotAt = Date.now();
  for (let i = 0; i < tickers.length; i += 100) {
    const chunk = tickers.slice(i, i + 100);
    const res = await alpacaGet<Record<string, any>>(`/v2/stocks/snapshots?symbols=${chunk.map(encodeURIComponent).join(',')}&feed=iex`);
    for (const ticker of chunk) {
      const s = res?.[ticker];
      if (!s) continue;
      const price = Number(s.latestTrade?.p ?? s.minuteBar?.c ?? s.dailyBar?.c);
      if (!(price > 0)) continue;
      const quote: AlpacaQuote = {
        price,
        prevClose: Number(s.prevDailyBar?.c) || null,
        high: Number(s.dailyBar?.h) || null,
        low: Number(s.dailyBar?.l) || null,
        volume: Number(s.dailyBar?.v) || null,
        tradeAt: Date.parse(s.latestTrade?.t ?? '') || Date.now(),
        lastTradeAt: Number(s.latestTrade?.p) > 0 ? Date.parse(s.latestTrade?.t ?? '') || null : null,
      };
      snapshots.set(ticker, quote);
      quoteWatchers.get(ticker)?.forEach((l) => l(quote));
    }
  }
}

function scheduleSnapshots(): void {
  if (snapshotTimer !== null) return;
  snapshotTimer = setTimeout(() => {
    snapshotTimer = null;
    const missing = [...quoteWatchers.keys()].filter((t) => !snapshots.has(t));
    loadSnapshots(missing).catch((err) => console.warn('Alpaca snapshot failed', err));
  }, 300);
}

function updateFallback(): void {
  if (quoteWatchers.size === 0) {
    if (fallbackTimer !== null) clearInterval(fallbackTimer);
    fallbackTimer = null;
    return;
  }
  if (fallbackTimer !== null) return;
  fallbackTimer = setInterval(() => {
    if (document.hidden || !keyStore.get()) return;
    const down = !alpacaStream.isConnected();
    // Socket down: every watched symbol every 15 s. Socket up: only the symbols beyond its 30, once a minute.
    const tickers = [...quoteWatchers.keys()].filter((t) => down || !quoteStreams.has(t));
    if (tickers.length === 0 || Date.now() - lastSnapshotAt < (down ? 14_000 : 59_000)) return;
    loadSnapshots(tickers).catch(() => undefined);
  }, 15_000);
}

/** Last price, previous close and the day's range of one stock. */
export function watchAlpacaQuote(ticker: string, listener: (q: AlpacaQuote) => void): () => void {
  let set = quoteWatchers.get(ticker);
  if (!set) {
    set = new Set();
    quoteWatchers.set(ticker, set);
    const off = streamTrades(
      ticker,
      (t) => {
        const prev = snapshots.get(ticker);
        const ts = Date.parse(t.t) || Date.now();
        if (!prev || !(t.p > 0)) return;
        const next: AlpacaQuote = {
          ...prev,
          price: t.p,
          high: prev.high !== null ? Math.max(prev.high, t.p) : null,
          low: prev.low !== null ? Math.min(prev.low, t.p) : null,
          volume: prev.volume !== null ? prev.volume + t.s : null,
          tradeAt: ts,
          lastTradeAt: Date.parse(t.t) || prev.lastTradeAt,
        };
        snapshots.set(ticker, next);
        quoteWatchers.get(ticker)?.forEach((l) => l(next));
      },
      false
    );
    if (off) quoteStreams.set(ticker, off);
  }
  set.add(listener);
  const known = snapshots.get(ticker);
  if (known) listener(known);
  else scheduleSnapshots();
  updateFallback();
  return () => {
    const current = quoteWatchers.get(ticker);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      quoteWatchers.delete(ticker);
      quoteStreams.get(ticker)?.();
      quoteStreams.delete(ticker);
    }
    updateFallback();
  };
}
