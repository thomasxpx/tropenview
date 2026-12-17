/**
 * Open interest for the liquidation heatmap (src/shared/liqmap.ts): which perpetual a chart's symbol reads, and its
 * series, loaded once and kept.
 *
 * Where it comes from:
 *   - Binance futures `fapi.binance.com/futures/data/openInterestHist` (500 rows a request, the last 30 days) and
 *     Bybit `v5/market/open-interest` (200 rows a request) answer a page directly, through the request budget of
 *     net.ts.
 *   - OKX sends no CORS headers and Hyperliquid has no history at all: both come from the box service (:3010,
 *     server/alerts/oi.ts), which fetches OKX's and records Hyperliquid's every 5 minutes.
 *
 * What is asked, and how seldom: one period per chart interval (`oiPeriodFor`: hourly for every chart of an hour
 * and more, so a change between 1h, 4h and 1D loads nothing), kept in memory and, for the two exchanges a page
 * reads itself, in localStorage, so a reload loads nothing either. A kept series is asked again only for its new
 * samples, one request, once a sample is due (`oiDueAt`): for the hourly series that is one request an hour, and
 * only while a chart shows the heatmap.
 */
import { coarsenOi, DAY, HL_RECORD_MS, HOUR, MINUTE, isHlCoin, mergeOi, oiDueAt, type OiRow } from '../shared/oi';
import { parseBybitTicker } from './bybit';
import { boxFetch } from './boxStream';
import { chartRegistry } from './chartRegistry';
import { describeSymbol, splitBinanceSymbol } from './symbolMeta';
import { parseSymbolId } from './symbolIds';
import { netRequest } from './net';
import { parseOkxInstId } from './okx';
import { watchlistsStore } from './watchlists';

type OiVenue = 'binance' | 'bybit' | 'okx' | 'hyperliquid';

interface OiSource {
  venue: OiVenue;
  /** The perpetual as its exchange names it: "BTCUSDT", "BTCPERP", "BTC-USDT-SWAP", "BTC", "xyz:AAPL". */
  symbol: string;
  /** For the legend: "Binance BTCUSDT.P". */
  label: string;
  /** The chart shows another market of the coin (its spot pair): this is the coin's perpetual. */
  proxy: boolean;
}

export interface OiSeries {
  key: string;
  period: number;
  /** Contracts (base coin) at an instant, oldest first. */
  rows: OiRow[];
  /** When the source was last asked. */
  triedAt: number;
  /** The source has no such perpetual. */
  none: boolean;
  /** Binance lists some coins per 1000 ("1000PEPEUSDT"): the name that answered and what one contract holds. */
  alias?: string;
  multiplier?: number;
  /** Hyperliquid: since when the box has recorded the coin (null: not yet), and whether it is on its list. */
  recordedFrom?: number | null;
  watched?: boolean;
}

/** Quotes that make a notional in dollars: the heat is printed in USD. */
export const USD_QUOTES = new Set(['USDT', 'USDC', 'USD', 'FDUSD', 'BUSD', 'TUSD', 'DAI', 'USDE', 'USDH', 'USDT0']);

/** The pair of one of TradingView's crypto symbols (BINANCE:BTCUSDT, COINBASE:BTCUSD); null for its other symbols (an index, a market cap). */
export function tvCryptoPair(id: string): { base: string; quote: string } | null {
  const meta = describeSymbol(id);
  if (meta.category !== 'crypto') return null;
  const ticker = meta.ticker.replace(/\.P$/, '').toUpperCase();
  let { base, quote } = splitBinanceSymbol(ticker);
  // Dollar pairs Binance does not quote (CRYPTO:BTCUSD, BITSTAMP:ETHUSD: TradingView's long histories).
  if (!quote && ticker.length > 3 && ticker.endsWith('USD')) [base, quote] = [ticker.slice(0, -3), 'USD'];
  return base && quote ? { base, quote } : null;
}

/**
 * The perpetual whose open interest a chart of `id` reads, or null when there is none: a perpetual reads its own; a
 * spot pair quoted in dollars reads the coin's perpetual on the same exchange when `usePerp` is on (Binance spot
 * and TradingView's crypto symbols: Binance's USDT perpetual); pools, stocks, indices and spreads have none.
 */
export function oiSourceFor(id: string, usePerp: boolean): OiSource | null {
  const parsed = parseSymbolId(id);
  switch (parsed.source) {
    case 'hyperliquid': {
      if (!parsed.spot) return isHlCoin(parsed.code) ? { venue: 'hyperliquid', symbol: parsed.code, label: `Hyperliquid ${parsed.code}`, proxy: false } : null;
      const meta = describeSymbol(id);
      if (!usePerp || !USD_QUOTES.has(meta.quote.toUpperCase()) || !isHlCoin(meta.base)) return null;
      return { venue: 'hyperliquid', symbol: meta.base, label: `Hyperliquid ${meta.base} perp`, proxy: true };
    }
    case 'bybit': {
      const m = parseBybitTicker(parsed.code);
      if (m.category === 'linear') return { venue: 'bybit', symbol: m.symbol, label: `Bybit ${parsed.code}`, proxy: false };
      if (!usePerp || !m.base || !USD_QUOTES.has(m.quote)) return null;
      return { venue: 'bybit', symbol: `${m.base}USDT`, label: `Bybit ${m.base}USDT.P`, proxy: true };
    }
    case 'okx': {
      const inst = parseOkxInstId(parsed.code);
      if (inst.kind === 'perp') return { venue: 'okx', symbol: parsed.code, label: `OKX ${inst.ticker}`, proxy: false };
      if (!usePerp || !inst.base || !USD_QUOTES.has(inst.quote)) return null;
      return { venue: 'okx', symbol: `${inst.base}-USDT-SWAP`, label: `OKX ${inst.base}USDT.P`, proxy: true };
    }
    case 'binance': {
      const { base, quote } = splitBinanceSymbol(parsed.code);
      if (!usePerp || !base || !USD_QUOTES.has(quote)) return null;
      return { venue: 'binance', symbol: `${base}USDT`, label: `Binance ${base}USDT.P`, proxy: true };
    }
    case 'tv': {
      // TradingView's crypto symbols (BINANCE:BTCUSDT, COINBASE:BTCUSD): the coin's perpetual on Binance.
      const pair = usePerp ? tvCryptoPair(id) : null;
      if (!pair || !USD_QUOTES.has(pair.quote)) return null;
      return { venue: 'binance', symbol: `${pair.base}USDT`, label: `Binance ${pair.base}USDT.P`, proxy: true };
    }
    default:
      return null;
  }
}

const BINANCE_PERIODS = new Map<number, string>([[5 * MINUTE, '5m'], [15 * MINUTE, '15m'], [30 * MINUTE, '30m'], [HOUR, '1h']]);
const BYBIT_PERIODS = new Map<number, string>([[5 * MINUTE, '5min'], [15 * MINUTE, '15min'], [30 * MINUTE, '30min'], [HOUR, '1h']]);
const BINANCE_PAGE = 500;
const BYBIT_PAGE = 200;

const STORE_KEY = 'openview_oi_v1_';
const INDEX_KEY = 'openview_oi_v1_index';
/** Series kept in localStorage at most: about 20 KB each. */
const STORE_MAX = 12;

const memory = new Map<string, OiSeries>();
const flights = new Map<string, Promise<OiSeries>>();
/** Requests made for open interest since the page loaded, per source (the checks and the Sources view read it). */
const counts: Record<string, number> = { binance: 0, bybit: 0, okx: 0, hyperliquid: 0 };

const keyOf = (source: OiSource, period: number): string => `${source.venue}:${source.symbol}:${period}`;
const persisted = (venue: OiVenue): boolean => venue === 'binance' || venue === 'bybit';

function readStored(key: string): OiSeries | null {
  try {
    const raw = localStorage.getItem(STORE_KEY + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OiSeries;
    if (!parsed || !Array.isArray(parsed.rows) || typeof parsed.triedAt !== 'number' || typeof parsed.period !== 'number') return null;
    return { ...parsed, key };
  } catch {
    return null;
  }
}

function writeStored(series: OiSeries): void {
  try {
    const index: string[] = JSON.parse(localStorage.getItem(INDEX_KEY) || '[]');
    const next = [series.key, ...(Array.isArray(index) ? index : []).filter((k) => k !== series.key)];
    for (const old of next.splice(STORE_MAX)) localStorage.removeItem(STORE_KEY + old);
    localStorage.setItem(INDEX_KEY, JSON.stringify(next));
    localStorage.setItem(STORE_KEY + series.key, JSON.stringify(series));
  } catch {
    /* the quota, or no storage: the copy in memory serves this page */
  }
}

function peek(source: OiSource, period: number): OiSeries | null {
  const key = keyOf(source, period);
  const mem = memory.get(key);
  if (mem) return mem;
  if (!persisted(source.venue)) return null;
  const stored = readStored(key);
  if (stored) memory.set(key, stored);
  return stored;
}

/** When a kept series should be asked again (see `oiDueAt`); Hyperliquid's gains a sample every 5 minutes whatever the period. */
function dueAt(source: OiSource, series: OiSeries): number {
  if (series.none) return series.triedAt + DAY;
  if (series.rows.length === 0) return series.triedAt + (source.venue === 'hyperliquid' ? HL_RECORD_MS : 2 * MINUTE);
  const last = series.rows[series.rows.length - 1][0];
  return oiDueAt(last, source.venue === 'hyperliquid' ? HL_RECORD_MS : series.period, series.triedAt);
}

interface Fetched {
  rows: OiRow[];
  none?: boolean;
  /** The rows continue what was kept; false: they replace it. */
  append: boolean;
  alias?: string;
  multiplier?: number;
  recordedFrom?: number | null;
  watched?: boolean;
}

async function binanceJson(symbol: string, period: number, extra: string): Promise<Array<{ sumOpenInterest: string; timestamp: number }> | null> {
  counts.binance += 1;
  const { response } = await netRequest('binancef', `https://fapi.binance.com/futures/data/openInterestHist?symbol=${encodeURIComponent(symbol)}&period=${BINANCE_PERIODS.get(period)}&limit=${BINANCE_PAGE}${extra}`);
  // 400: not a symbol of the futures market at all.
  if (response.status === 400) return null;
  if (!response.ok) throw new Error(`Binance Futures returned ${response.status}`);
  const data = await response.json();
  return Array.isArray(data) ? data : null;
}

async function loadBinance(source: OiSource, period: number, kept: OiSeries | null): Promise<Fetched> {
  const parse = (data: Array<{ sumOpenInterest: string; timestamp: number }>, multiplier: number): OiRow[] =>
    data
      .map((r): OiRow => [Number(r.timestamp), Number(r.sumOpenInterest) * multiplier])
      .filter((r) => Number.isFinite(r[0]) && Number.isFinite(r[1]))
      .sort((a, b) => a[0] - b[0]);
  const last = kept?.rows.length ? kept.rows[kept.rows.length - 1][0] : 0;
  if (kept && last > 0 && Date.now() - last < (BINANCE_PAGE - 2) * period) {
    // Only what is new since the last sample: one request.
    const data = await binanceJson(kept.alias ?? source.symbol, period, `&startTime=${last + 1}`);
    return { rows: data ? parse(data, kept.multiplier ?? 1) : [], append: true, alias: kept.alias, multiplier: kept.multiplier };
  }
  // Nothing kept: the newest 500 rows and, for the hourly series, the rest of the 30 days Binance keeps.
  let name = source.symbol;
  let multiplier = 1;
  let data = await binanceJson(name, period, '');
  if ((!data || data.length === 0) && !name.startsWith('1000')) {
    // PEPE, SHIB, BONK and the like trade per 1000 on the futures market.
    name = `1000${source.symbol}`;
    multiplier = 1000;
    data = await binanceJson(name, period, '');
  }
  if (!data || data.length === 0) return { rows: [], none: true, append: false };
  let rows = parse(data, multiplier);
  if (period >= HOUR && rows.length >= BINANCE_PAGE) {
    const older = await binanceJson(name, period, `&endTime=${rows[0][0] - 1}`);
    if (older) rows = mergeOi(parse(older, multiplier), rows);
  }
  return { rows, append: false, alias: name === source.symbol ? undefined : name, multiplier: multiplier === 1 ? undefined : multiplier };
}

interface BybitAnswer {
  retCode: number;
  retMsg: string;
  result?: { list?: Array<{ openInterest: string; timestamp: string }>; nextPageCursor?: string };
}

async function bybitJson(symbol: string, period: number, extra: string): Promise<BybitAnswer> {
  counts.bybit += 1;
  const { response } = await netRequest('bybit', `https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${encodeURIComponent(symbol)}&intervalTime=${BYBIT_PERIODS.get(period)}&limit=${BYBIT_PAGE}${extra}`);
  if (!response.ok) throw new Error(`Bybit returned ${response.status}`);
  return (await response.json()) as BybitAnswer;
}

async function loadBybit(source: OiSource, period: number, kept: OiSeries | null): Promise<Fetched> {
  const parse = (answer: BybitAnswer): OiRow[] =>
    (answer.result?.list ?? [])
      .map((r): OiRow => [Number(r.timestamp), Number(r.openInterest)])
      .filter((r) => Number.isFinite(r[0]) && Number.isFinite(r[1]))
      .sort((a, b) => a[0] - b[0]);
  const last = kept?.rows.length ? kept.rows[kept.rows.length - 1][0] : 0;
  if (kept && last > 0 && Date.now() - last < (BYBIT_PAGE - 2) * period) {
    const answer = await bybitJson(source.symbol, period, `&startTime=${last + 1}&endTime=${Date.now()}`);
    if (answer.retCode !== 0) throw new Error(`Bybit: ${answer.retMsg}`);
    return { rows: parse(answer), append: true };
  }
  // Nothing kept: 200 rows a request from the newest back, 800 hours (33 days) or 400 of the shorter periods.
  let answer = await bybitJson(source.symbol, period, '');
  // 10001: Bybit has no such perpetual.
  if (answer.retCode === 10001) return { rows: [], none: true, append: false };
  if (answer.retCode !== 0) throw new Error(`Bybit: ${answer.retMsg}`);
  let rows = parse(answer);
  const pages = period >= HOUR ? 4 : 2;
  for (let page = 1; page < pages && (answer.result?.list?.length ?? 0) >= BYBIT_PAGE && answer.result?.nextPageCursor; page++) {
    answer = await bybitJson(source.symbol, period, `&cursor=${encodeURIComponent(answer.result.nextPageCursor)}`);
    if (answer.retCode !== 0) break;
    rows = mergeOi(parse(answer), rows);
  }
  return rows.length ? { rows, append: false } : { rows: [], none: true, append: false };
}

/** The box service's part: OKX's history as it fetched it, Hyperliquid's as it recorded it. */
async function loadBox(source: OiSource, period: number, kept: OiSeries | null): Promise<Fetched> {
  const last = kept?.rows.length ? kept.rows[kept.rows.length - 1][0] : 0;
  const hl = source.venue === 'hyperliquid';
  counts[source.venue] += 1;
  const query = hl ? `hl?coin=${encodeURIComponent(source.symbol)}` : `okx?instId=${encodeURIComponent(source.symbol)}`;
  let response: Response;
  try {
    response = await boxFetch('markets', `/api/oi/${query}&period=${period}${last ? `&since=${last}` : ''}`);
  } catch {
    throw new Error('The box service (port 3010) could not be reached.');
  }
  if (response.status === 404) throw new Error('The box service has no open interest yet: it runs an older version.');
  const body = (await response.json().catch(() => null)) as { rows?: OiRow[]; none?: boolean; first?: number | null; watched?: boolean; error?: string } | null;
  if (!response.ok || !body || !Array.isArray(body.rows)) throw new Error(body?.error || `The box service returned ${response.status}`);
  return { rows: body.rows, none: body.none === true, append: last > 0, recordedFrom: hl ? body.first ?? null : undefined, watched: hl ? body.watched === true : undefined };
}

/**
 * The series of a perpetual at a period: what is kept when no new sample is due, otherwise the kept rows plus the
 * new ones (one request), or the whole history the first time. Calls for the same series share one load.
 */
function get(source: OiSource, period: number): Promise<OiSeries> {
  const key = keyOf(source, period);
  let kept = peek(source, period);
  if (kept && Date.now() < dueAt(source, kept)) return Promise.resolve(kept);
  // Another tab of this browser may have asked meanwhile: its copy serves this one too.
  if (kept && persisted(source.venue)) {
    const stored = readStored(key);
    if (stored && stored.triedAt > kept.triedAt) {
      memory.set(key, stored);
      kept = stored;
      if (Date.now() < dueAt(source, stored)) return Promise.resolve(stored);
    }
  }
  const before = kept;
  const flying = flights.get(key);
  if (flying) return flying;
  const flight = (async (): Promise<OiSeries> => {
    const triedAt = Date.now();
    try {
      const fetched = await (source.venue === 'binance' ? loadBinance(source, period, before) : source.venue === 'bybit' ? loadBybit(source, period, before) : loadBox(source, period, before));
      let rows = fetched.append && before ? mergeOi(before.rows, fetched.rows) : fetched.rows;
      // Hyperliquid's newest sample moves on every 5 minutes: of a period that is still running only the last one stays.
      if (source.venue === 'hyperliquid' && period > HL_RECORD_MS) rows = coarsenOi(rows, period);
      // Two months of hours at most: the heatmap has no use for more, and the copy in localStorage stays small.
      const series: OiSeries = {
        key,
        period,
        rows: rows.length > 1500 ? rows.slice(rows.length - 1500) : rows,
        triedAt,
        none: fetched.none === true && rows.length === 0,
        alias: fetched.alias,
        multiplier: fetched.multiplier,
        recordedFrom: fetched.recordedFrom,
        watched: fetched.watched,
      };
      memory.set(key, series);
      if (persisted(source.venue)) writeStored(series);
      return series;
    } catch (err) {
      // What is kept still serves; the next try waits for the next due time.
      if (before) memory.set(key, { ...before, triedAt });
      throw err;
    } finally {
      flights.delete(key);
    }
  })();
  flights.set(key, flight);
  return flight;
}

// --- the Hyperliquid coins the box records for this page ------------------------------------------------------

const WATCH_KEY = 'openview_oi_watch_v1';
let watchTimer = 0;

/** Hyperliquid perps shown without being in a list or on a chart: the coins of the details panel's derivatives block. */
const alsoWatched = new Set<string>();

function wantedHlCoins(): string[] {
  const out = new Set<string>(alsoWatched);
  const add = (id: string) => {
    const source = oiSourceFor(id, true);
    if (source?.venue === 'hyperliquid') out.add(source.symbol);
  };
  for (const chart of chartRegistry.getAll()) add(chart.symbol);
  for (const list of watchlistsStore.get().lists) for (const section of list.sections) for (const id of section.symbols) add(id);
  return [...out].sort().slice(0, 80);
}

/**
 * Tells the box which Hyperliquid perps this browser shows (open charts and every watchlist), so that it records
 * their open interest: when the set changes, and again after 6 hours. One small request to the box, none to
 * Hyperliquid: the box's one request per dex carries every coin. It goes to the alerts address of the service, so a
 * test page, whose alerts are a throw-away instance, never adds its coins to the real list.
 */
function syncWatch(): void {
  window.clearTimeout(watchTimer);
  watchTimer = window.setTimeout(() => {
    const coins = wantedHlCoins();
    if (coins.length === 0) return;
    const signature = coins.join(',');
    try {
      const sent = JSON.parse(localStorage.getItem(WATCH_KEY) || 'null') as { at: number; coins: string } | null;
      if (sent && sent.coins === signature && Date.now() - sent.at < 6 * HOUR) return;
    } catch {
      /* send it */
    }
    boxFetch('alerts', '/api/oi/watch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ coins }) })
      .then((res) => {
        if (!res.ok) return;
        try {
          localStorage.setItem(WATCH_KEY, JSON.stringify({ at: Date.now(), coins: signature }));
        } catch {
          /* asked again on the next change */
        }
      })
      .catch(() => undefined);
  }, 4000);
}

let watching = false;
function startWatch(): void {
  if (watching) return;
  watching = true;
  watchlistsStore.subscribe(syncWatch);
  syncWatch();
}

export const OpenInterest = {
  get,
  peek,
  dueAt,
  /** Requests made for open interest since the page loaded, per source. */
  counts: (): Record<string, number> => ({ ...counts }),
  /** Test hook: forget every series kept (memory and localStorage). */
  forget(): void {
    memory.clear();
    try {
      for (const key of JSON.parse(localStorage.getItem(INDEX_KEY) || '[]') as string[]) localStorage.removeItem(STORE_KEY + key);
      localStorage.removeItem(INDEX_KEY);
    } catch {
      /* nothing kept */
    }
  },
  startWatch,
  /** A chart changed its symbol: the box's list of coins follows. */
  syncWatch,
  /** A Hyperliquid perp is shown that no list or chart names: the box records it too. */
  alsoWatch(coin: string): void {
    if (!isHlCoin(coin) || alsoWatched.has(coin)) return;
    alsoWatched.add(coin);
    syncWatch();
  },
};
