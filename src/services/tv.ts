import { useEffect, useState } from 'react';
import type { KLineBar } from './binance';
import { boxFetch, boxUrl, onStream, serviceUrl } from './boxStream';
import { readJson, Store, writeJson } from '../lib/store';
import { dataMode, decimalsOfScale, delaySeconds, isTvSymbolId, marketStatus, splitTvSymbol, type TvDataMode, type TvMarketStatus, type TvSymbolInfo } from '../shared/tvfeed';
import { extraHoursOf, type ExtraHours } from '../shared/prepost';

/**
 * TradingView's own symbols (TVC:US10Y, CBOE:VIX, SP:SPX, NASDAQ:AAPL, ECONOMICS:USINTR...): indices, yields,
 * stocks, ETFs, futures, economic data. The page never talks to TradingView: the box service holds one connection
 * for every page (server/alerts/tvfeed.ts) and serves history over REST and live bars and quotes on the page's one
 * event stream.
 */

export type { TvSymbolInfo } from '../shared/tvfeed';

const INFO_KEY = 'openview_tv_symbols_v1';
const INFO_CAP = 400;

export interface TvSearchRow {
  symbol: string;
  ticker: string;
  description: string;
  exchange: string;
  type: string;
  typespecs?: string[];
  logoid?: string;
  logoids?: string[];
  sourceLogoid?: string;
  sourceId?: string;
  country?: string;
  currency?: string;
}

// ---------------------------------------------------------------------------
// What is known of a symbol (name, exchange, decimals, session): kept across reloads, so that a watchlist row or a
// saved layout shows its name before the service has answered.
// ---------------------------------------------------------------------------

const infos = new Map<string, TvSymbolInfo>(Object.entries(readJson<Record<string, TvSymbolInfo>>(INFO_KEY, {})));
/** Rows of a search answer: known for as long as the page lives. */
const hints = new Map<string, TvSymbolInfo>();
/** Changes when a symbol's name, exchange, type, decimals or logo became known or changed. */
export const tvSymbolsVersion = new Store<number>(0);
let saveTimer: number | null = null;

function saveSoon(): void {
  if (saveTimer !== null) return;
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    const entries = [...infos.entries()].slice(-INFO_CAP);
    writeJson(INFO_KEY, Object.fromEntries(entries));
  }, 500);
}

const SHOWN: Array<keyof TvSymbolInfo> = ['description', 'exchange', 'type', 'pricescale', 'logoid', 'delay', 'session', 'timezone', 'plots', 'hasIntraday', 'sourceLogoid', 'currency'];

export function rememberTvSymbol(symbol: string, patch: Partial<TvSymbolInfo> | null | undefined, keep = true): void {
  if (!patch || !isTvSymbolId(symbol)) return;
  const prev = infos.get(symbol) ?? hints.get(symbol);
  const clean: Partial<TvSymbolInfo> = {};
  for (const [k, v] of Object.entries(patch)) if (v !== undefined && v !== null && v !== '') (clean as Record<string, unknown>)[k] = v;
  const { exchange, name } = splitTvSymbol(symbol);
  const next: TvSymbolInfo = { name, description: '', exchange, type: '', pricescale: 100, timezone: 'Etc/UTC', delay: 0, ...prev, ...clean, symbol };
  const changed = !prev || SHOWN.some((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k]));
  if (keep) {
    // The entry moves to the end: the cap drops the ones not seen for longest.
    infos.delete(symbol);
    infos.set(symbol, next);
    if (changed || !hints.has(symbol)) saveSoon();
  } else if (!infos.has(symbol)) hints.set(symbol, next);
  else if (changed) infos.set(symbol, next);
  if (changed) tvSymbolsVersion.set((v) => v + 1);
}

/** A symbol known from a search row only is kept from now on (it was picked). */
export function keepTvSymbol(symbol: string): void {
  const hint = hints.get(symbol);
  if (!hint || infos.has(symbol)) return;
  infos.set(symbol, hint);
  saveSoon();
}

export function peekTvSymbol(symbol: string): TvSymbolInfo | null {
  return infos.get(symbol) ?? hints.get(symbol) ?? null;
}

/** Decimals a symbol's prices print with (TradingView's `pricescale`: 1000 for the yields, 100 for stocks). */
export function tvPrecision(symbol: string): number {
  const info = peekTvSymbol(symbol);
  return info ? decimalsOfScale(info.pricescale) : 2;
}

// ---------------------------------------------------------------------------
// REST
// ---------------------------------------------------------------------------

const UNREACHABLE = "The OpenView service on this box (port 3010) does not answer: TradingView's symbols come through it.";

async function getJson<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await boxFetch('markets', path);
  } catch {
    throw new Error(UNREACHABLE);
  }
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const err = new Error(body?.error ?? `The OpenView service answered ${res.status}.`) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = body?.code;
    throw err;
  }
  return body as T;
}

interface BarsAnswer {
  bars: Array<[number, number, number, number, number, number]>;
  hasMore: boolean;
  info: TvSymbolInfo | null;
  live: boolean;
  closeTime: number | null;
  source: 'tradingview' | 'yahoo' | 'fred';
}

/** Where a symbol's bars came from last ("yahoo" and "fred" while TradingView's feed is away). */
export const tvBarSources = new Map<string, BarsAnswer['source']>();
export const tvBarSourceVersion = new Store<number>(0);

const toBar = (b: number[], closeTime?: number | null): KLineBar => ({
  timestamp: b[0],
  open: b[1],
  high: b[2],
  low: b[3],
  close: b[4],
  volume: b[5] ?? 0,
  ...(closeTime ? { closeTime: closeTime - 1 } : {}),
});

// ---------------------------------------------------------------------------
// Session: regular or extended trading hours (the session button of TradingView's bottom toolbar)
// ---------------------------------------------------------------------------

export type TvSessionId = 'regular' | 'extended';
const SESSION_KEY = 'openview_tv_session_v1';

function savedSession(): TvSessionId {
  try {
    return localStorage.getItem(SESSION_KEY) === 'extended' ? 'extended' : 'regular';
  } catch {
    return 'regular';
  }
}

/** The session the charts of TradingView's symbols are asked in; kept for the browser. */
export const tvSessionStore = new Store<TvSessionId>(savedSession());

/** localStorage changed under the page: the session chosen in another browser of the account. */
export function reloadTvSession(): void {
  tvSessionStore.set(savedSession());
}

export function setTvSession(id: TvSessionId): void {
  tvSessionStore.set(id);
  try {
    localStorage.setItem(SESSION_KEY, id);
  } catch {
    /* private mode */
  }
}

/**
 * The sessions a symbol can be shown in on `interval`, as TradingView's button decides (chart-bottom-toolbar:
 * more than one public subsession, and no days, weeks or months): regular and extended here, [] for no button.
 */
export function tvSessionChoices(symbol: string, interval: string): TvSessionId[] {
  if (!/[smh]$/.test(interval)) return [];
  const subs = peekTvSymbol(symbol)?.subsessions ?? [];
  return subs.some((x) => x.id === 'regular') && subs.some((x) => x.id === 'extended') ? ['regular', 'extended'] : [];
}

/** The session a series of `symbol` on `interval` is asked in. */
export function tvSessionOf(symbol: string, interval: string): TvSessionId {
  return tvSessionStore.get() === 'extended' && tvSessionChoices(symbol, interval).includes('extended') ? 'extended' : 'regular';
}

/**
 * TradingView's names of a session (module 84135, context "sessions"): the button's short one, and the menu row's,
 * which is shorter for a stock.
 */
export function tvSessionLabels(symbol: string, id: TvSessionId): { short: string; label: string } {
  const info = peekTvSymbol(symbol);
  const description = (info?.subsessions?.find((x) => x.id === id)?.description ?? '').toLowerCase();
  const stock = info?.type === 'stock';
  if (id === 'regular') return { short: 'RTH', label: stock ? 'Regular' : 'Regular trading hours' };
  if (description === 'electronic trading hours') return { short: 'ETH', label: 'Electronic trading hours' };
  return { short: 'ETH', label: stock ? 'Extended' : 'Extended trading hours' };
}

/** Bars ending at `endTime` (default now), newest `limit` bars, oldest first. */
export async function fetchTvCandles(symbol: string, interval: string, opts: { endTime?: number; limit?: number } = {}): Promise<{ bars: KLineBar[]; precision: number; hasMore: boolean }> {
  const params = new URLSearchParams({ symbol, interval, limit: String(Math.max(1, Math.min(opts.limit ?? 1000, 5000))) });
  if (opts.endTime !== undefined) params.set('before', String(opts.endTime + 1));
  if (tvSessionOf(symbol, interval) === 'extended') params.set('session', 'extended');
  let body: BarsAnswer;
  try {
    body = await getJson<BarsAnswer>(`/api/tv/bars?${params}`);
  } catch (err) {
    // No intraday bars of this symbol (economic data): remembered, so the interval menu offers the days only.
    if ((err as { code?: string }).code === 'no_data' && /[smh]$/.test(interval)) rememberTvSymbol(symbol, { hasIntraday: false });
    throw err;
  }
  if (body.info) rememberTvSymbol(symbol, body.info);
  if (tvBarSources.get(symbol) !== body.source) {
    tvBarSources.set(symbol, body.source);
    tvBarSourceVersion.set((v) => v + 1);
  }
  const bars = body.bars.map((b) => toBar(b));
  const precision = body.info ? decimalsOfScale(body.info.pricescale) : tvPrecision(symbol);
  return { bars, precision, hasMore: body.hasMore && bars.length > 0 };
}

const searchCache = new Map<string, { at: number; rows: Promise<TvSearchRow[]> }>();

/** TradingView's symbol search through the service. `type` is its `search_type` ('' for all). */
export function tvSearch(text: string, type = '', exchange = ''): Promise<TvSearchRow[]> {
  const key = `${text.trim().toUpperCase()}|${type}|${exchange}`;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.rows;
  const rows = getJson<{ rows: TvSearchRow[] }>(`/api/tv/search?text=${encodeURIComponent(text.trim())}&type=${encodeURIComponent(type)}&exchange=${encodeURIComponent(exchange)}`).then((body) => {
    for (const row of body.rows) rememberTvRow(row, false);
    return body.rows;
  });
  searchCache.set(key, { at: Date.now(), rows });
  rows.catch(() => searchCache.delete(key));
  if (searchCache.size > 200) for (const [k, v] of searchCache) if (Date.now() - v.at > 5 * 60_000) searchCache.delete(k);
  return rows;
}

/** A search row's facts; `keep` once the row was picked (it is then known after a reload too). */
export function rememberTvRow(row: TvSearchRow, keep: boolean): void {
  rememberTvSymbol(
    row.symbol,
    {
      name: row.ticker,
      description: row.description,
      listedExchange: row.exchange,
      type: row.type,
      typespecs: row.typespecs,
      logoid: row.logoid ?? row.logoids?.[0],
      sourceLogoid: row.sourceLogoid,
      sourceId: row.sourceId,
      country: row.country,
      currency: row.currency,
      // Economic series come in days only: known from the row, so the chart opens on 1D at once.
      hasIntraday: row.type === 'economic' ? false : undefined,
    },
    keep
  );
}

export interface Recessions {
  /** [first day, last day] in ms UTC; the last end is null while a recession runs. */
  periods: Array<[number, number | null]>;
  fetchedAt: number;
  source: string;
}

let recessions: Promise<Recessions> | null = null;
let recessionsAt = 0;

/** NBER recession periods (FRED USRECD through the service, which asks FRED at most once a day). */
export function loadRecessions(): Promise<Recessions> {
  if (recessions && Date.now() - recessionsAt < 6 * 3_600_000) return recessions;
  recessionsAt = Date.now();
  recessions = getJson<Recessions>('/api/recessions');
  recessions.catch(() => {
    recessions = null;
  });
  return recessions;
}

// ---------------------------------------------------------------------------
// Live: what this page shows, said to the service under the stream's id
// ---------------------------------------------------------------------------

export interface TvQuote {
  price: number;
  change: number | null;
  changePct: number | null;
  prevClose: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  /** The market's state now. */
  session: TvMarketStatus | null;
  /** Seconds of delay, 0 for real-time. */
  delay: number;
  mode: TvDataMode;
  /**
   * The price of the pre-market, post-market or overnight session that runs now, with its change from the regular
   * close; null in any other session, as TradingView shows these prices only while their session runs.
   */
  ext: ExtraHours | null;
  /** Time of the last regular price, seconds. */
  lastTime: number | null;
  precision: number;
}

type BarListener = (bar: KLineBar) => void;
type QuoteListener = (quote: TvQuote) => void;

const barSubs = new Map<string, Set<BarListener>>();
const quoteSubs = new Map<string, Set<QuoteListener>>();
const quoteState = new Map<string, Record<string, any>>();
/** For the checks: quote fields laid over the feed's for a symbol (a pre-market morning at any hour of the day). */
const pinned = new Map<string, Record<string, any>>();
/** The stream's id at the service; null while there is none. */
let client: string | null = null;
let listening: EventSource | null = null;
let own: EventSource | null = null;
let ownRetry: number | null = null;
let ownRetryMs = 5000;
let pushTimer: number | null = null;
let hooked = false;

const num = (v: unknown): number | null => (typeof v === 'number' && isFinite(v) ? v : null);

function quoteOf(symbol: string, q: Record<string, any>): TvQuote | null {
  const price = num(q.lp);
  if (price === null) return null;
  const scale = num(q.pricescale) ?? peekTvSymbol(symbol)?.pricescale ?? 100;
  return {
    price,
    change: num(q.ch),
    changePct: num(q.chp),
    prevClose: num(q.prev_close_price),
    high: num(q.high_price),
    low: num(q.low_price),
    volume: num(q.volume),
    session: marketStatus(q.current_session),
    delay: delaySeconds(q.update_mode),
    mode: dataMode(q.update_mode),
    ext: extraHoursOf(q),
    lastTime: num(q.lp_time),
    precision: decimalsOfScale(scale),
  };
}

/** What is known of a symbol's quote now: the feed's fields, with the pinned ones of a check over them. */
function quoteRecord(symbol: string): Record<string, any> | null {
  const known = quoteState.get(symbol);
  const pin = pinned.get(symbol);
  return pin ? { ...(known ?? {}), ...pin } : known ?? null;
}

function emitQuote(symbol: string): void {
  const record = quoteRecord(symbol);
  const quote = record ? quoteOf(symbol, record) : null;
  if (quote) quoteSubs.get(symbol)?.forEach((l) => l(quote));
}

/**
 * For the checks: lays quote fields of the feed's own names (`lp`, `current_session`, `rtc`, `rch`, `rchp`,
 * `rtc_time`...) over a symbol's quote until cleared with null, so that a session can be shown at any hour without
 * asking TradingView for anything.
 */
export function pinTvQuote(symbol: string, fields: Record<string, unknown> | null): void {
  if (fields) pinned.set(symbol, fields);
  else pinned.delete(symbol);
  emitQuote(symbol);
}

function onBarEvent(data: string): void {
  let msg: { k: string; b: number[]; ct: number | null };
  try {
    msg = JSON.parse(data);
  } catch {
    return;
  }
  const subs = barSubs.get(msg.k);
  if (!subs || !Array.isArray(msg.b)) return;
  const bar = toBar(msg.b, msg.ct);
  subs.forEach((l) => l({ ...bar }));
}

function onQuoteEvent(data: string): void {
  let msg: { s: string; q: Record<string, any>; ok: boolean };
  try {
    msg = JSON.parse(data);
  } catch {
    return;
  }
  const merged = { ...(quoteState.get(msg.s) ?? {}), ...msg.q };
  quoteState.set(msg.s, merged);
  if (merged.description || merged.pricescale) {
    rememberTvSymbol(msg.s, {
      name: merged.short_name,
      description: merged.description,
      exchange: merged.exchange,
      listedExchange: merged.listed_exchange,
      type: merged.type,
      typespecs: merged.typespecs,
      pricescale: merged.pricescale,
      logoid: merged.logoid ?? merged['base-currency-logoid'],
      sourceLogoid: merged['source-logoid'],
      currency: merged.currency_code,
      timezone: merged.timezone,
      format: merged.format,
      delay: delaySeconds(merged.update_mode),
      updateMode: merged.update_mode,
    });
  }
  emitQuote(msg.s);
}

function attach(es: EventSource): void {
  listening = es;
  client = null;
  es.addEventListener('hello', (e) => {
    if (listening !== es) return;
    try {
      client = JSON.parse((e as MessageEvent).data).client ?? null;
    } catch {
      client = null;
    }
    pushWatch();
  });
  es.addEventListener('tvbar', (e) => listening === es && onBarEvent((e as MessageEvent).data));
  es.addEventListener('tvquote', (e) => listening === es && onQuoteEvent((e as MessageEvent).data));
  es.addEventListener('error', () => {
    if (listening === es) client = null;
  });
}

function openOwn(): void {
  if (own || ownRetry !== null || typeof EventSource === 'undefined') return;
  let es: EventSource;
  try {
    es = new EventSource(boxUrl('markets', '/api/events'));
  } catch {
    return;
  }
  own = es;
  attach(es);
  es.addEventListener('hello', () => {
    ownRetryMs = 5000;
  });
  es.onerror = () => {
    if (own !== es) return;
    es.close();
    own = null;
    client = null;
    if (barSubs.size + quoteSubs.size === 0) return;
    ownRetry = window.setTimeout(() => {
      ownRetry = null;
      openOwn();
    }, ownRetryMs);
    ownRetryMs = Math.min(60_000, ownRetryMs * 2);
  };
}

/** The stream to listen on: the alerts' one when the markets are on the same service, else one of its own. */
function ensureStream(): void {
  if (serviceUrl('alerts') === serviceUrl('markets')) {
    if (hooked) return;
    hooked = true;
    onStream((es, url) => {
      if (url === serviceUrl('markets')) attach(es);
    });
    return;
  }
  openOwn();
}

/** Tells the service the whole set this page shows (60 ms after the last change, and on every new stream). */
function pushWatch(): void {
  if (pushTimer !== null) return;
  pushTimer = window.setTimeout(() => {
    pushTimer = null;
    if (!client) return;
    const series = [...barSubs.keys()].map((key) => {
      const [symbol, interval, session] = key.split('|');
      return { symbol, interval, session };
    });
    const sent = client;
    boxFetch('markets', '/api/tv/watch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client: sent, series, quotes: [...quoteSubs.keys()] }),
    })
      .then((res) => {
        // The service does not know the stream (it restarted): the next `hello` says the set again.
        if (res.status === 409 && client === sent) client = null;
      })
      .catch(() => {});
  }, 60);
}

/** Live updates of a series' forming bar (and each new bar). */
export function subscribeTvCandle(symbol: string, interval: string, onBar: BarListener): () => void {
  const key = `${symbol}|${interval}|${tvSessionOf(symbol, interval)}`;
  let set = barSubs.get(key);
  if (!set) {
    set = new Set();
    barSubs.set(key, set);
  }
  set.add(onBar);
  ensureStream();
  pushWatch();
  return () => {
    const subs = barSubs.get(key);
    if (!subs) return;
    subs.delete(onBar);
    if (subs.size === 0) {
      barSubs.delete(key);
      pushWatch();
    }
  };
}

/** A symbol's last price, change and market state; the listener gets what is known at once. */
export function watchTvQuote(symbol: string, listener: QuoteListener): () => void {
  let set = quoteSubs.get(symbol);
  if (!set) {
    set = new Set();
    quoteSubs.set(symbol, set);
  }
  set.add(listener);
  const known = quoteRecord(symbol);
  const quote = known ? quoteOf(symbol, known) : null;
  if (quote) listener(quote);
  ensureStream();
  pushWatch();
  return () => {
    const subs = quoteSubs.get(symbol);
    if (!subs) return;
    subs.delete(listener);
    if (subs.size === 0) {
      quoteSubs.delete(symbol);
      pushWatch();
    }
  };
}

export interface TvStatus {
  session: TvMarketStatus | null;
  delay: number;
  mode: TvDataMode;
}

/** The market state and data mode of a TradingView symbol for the legend; null for any other symbol. */
export function useTvStatus(symbol: string): TvStatus | null {
  const tv = isTvSymbolId(symbol);
  const [status, setStatus] = useState<TvStatus | null>(null);
  useEffect(() => {
    if (!tv) {
      setStatus(null);
      return;
    }
    const info = peekTvSymbol(symbol);
    setStatus({ session: null, delay: info?.delay ?? 0, mode: dataMode(info?.updateMode) });
    return watchTvQuote(symbol, (q) =>
      setStatus((prev) => (prev && prev.session === q.session && prev.delay === q.delay && prev.mode === q.mode ? prev : { session: q.session, delay: q.delay, mode: q.mode }))
    );
  }, [symbol, tv]);
  return tv ? status : null;
}

/** For the test hooks: what the page watches and under which stream id. */
export function tvDebug(): { client: string | null; series: string[]; quotes: string[]; url: string } {
  return { client, series: [...barSubs.keys()], quotes: [...quoteSubs.keys()], url: serviceUrl('markets') };
}
