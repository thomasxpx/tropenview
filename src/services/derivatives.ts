/**
 * The derivatives block of the symbol details panel: reads a coin's perpetual on Binance USDT-M, Bybit linear, OKX
 * swap and Hyperliquid, and keeps what it read. The rules for reading and adding up are in src/shared/derivs.ts.
 *
 * What is asked, and how seldom (the home address is shared, see net.ts):
 *   - only while the block is on screen for that coin, in a tab that is shown; a symbol passed over on the way
 *     through the watchlist asks nothing (the first request waits `SETTLE_MS`, and a load stops between two requests
 *     once another coin is shown);
 *   - every 5 minutes (`DERIVS_REFRESH_MS`); a snapshot is kept in memory and localStorage, so a reload or coming
 *     back to a coin within those 5 minutes asks nothing;
 *   - per refresh: Binance 2 requests (mark price with funding, open interest), Bybit 1 (its ticker has all three),
 *     OKX 2 (open interest, funding), Hyperliquid 1 (`metaAndAssetCtxs`, shared with the rest of the app);
 *   - once an hour, when the venue's next hourly sample is due: the open interest of the last day (Binance and Bybit
 *     1 request each of 26 rows; OKX's and Hyperliquid's come from the box, which fetches or records them) and the
 *     long/short ratios (Binance 2, Bybit 1, OKX's with its history);
 *   - Binance's list of funding intervals once in 6 hours.
 * Every request is a background one (net.ts): it never waits for a host's budget and never announces itself. A venue
 * whose minute is spent (someone looking through a whole watchlist) is left out, named in the block, and asked once
 * there is room again and the block is still on screen, alone: the venues already read are not asked twice. Any
 * other failure waits for the next refresh. Nothing here loops.
 */
import {
  BINANCE_FUNDING_HOURS,
  bybitOiAgo,
  DERIVS_HISTORY_ROWS,
  DERIVS_REFRESH_MS,
  DERIVS_VENUES,
  derivsCoinOfBase,
  hlUsdHistory,
  HYPERLIQUID_FUNDING_HOURS,
  longShareOfRatio,
  oiAgoFromUsdHistory,
  parseBinanceFundingHours,
  parseBinanceMark,
  parseBinanceOiHistory,
  parseBinanceOpenInterest,
  parseBinanceRatio,
  parseBybitLinearTicker,
  parseBybitOiHistory,
  parseBybitRatio,
  parseOkxBoxDerivs,
  parseOkxFunding,
  parseOkxOpenInterest,
  venueSymbolCandidates,
  type DerivsVenue,
  type TimedValue,
  type VenueReading,
} from '../shared/derivs';
import { DAY, HOUR, MINUTE, oiDueAt } from '../shared/oi';
import { boxFetch } from './boxStream';
import { parseBybitTicker } from './bybit';
import { getHlSnapshot, hlSnapshotTime } from './hyperliquid';
import { describeSymbol, splitBinanceSymbol } from './symbolMeta';
import { parseSymbolId } from './symbolIds';
import { cached, NetBusyError, netRequest, type NetHost } from './net';
import { parseOkxInstId } from './okx';
import { OpenInterest, tvCryptoPair, USD_QUOTES } from './openInterest';

export interface DerivsSnapshot {
  coin: string;
  /** When the venues were last asked. */
  at: number;
  /** The venues that list the coin's perpetual, as last read. */
  readings: VenueReading[];
  /** Venues that could not be read this time, and why. One read within the last half hour stays in `readings`. */
  errors: Partial<Record<DerivsVenue, string>>;
  /** A venue's request budget was spent: when it can be asked. */
  retryAt?: number;
}

/**
 * The coin whose perpetuals the details of `id` show, or null when the block has nothing to say: any crypto market
 * quoted in dollars (an exchange pair, a perpetual, one of TradingView's crypto symbols) is its base coin; stocks,
 * indices, on-chain pools, spreads and pairs quoted in another coin have none.
 */
export function derivsCoinFor(id: string): string | null {
  const parsed = parseSymbolId(id);
  const dollarBase = (base: string, quote: string): string | null => (base && USD_QUOTES.has(quote.toUpperCase()) ? derivsCoinOfBase(base) : null);
  switch (parsed.source) {
    case 'hyperliquid': {
      const meta = describeSymbol(id);
      // Hyperliquid's builder dexes list stocks, commodities and indices as perpetuals too.
      if (meta.category !== 'crypto') return null;
      if (parsed.spot) return dollarBase(meta.base, meta.quote);
      return derivsCoinOfBase(parsed.dex ? parsed.code.slice(parsed.dex.length + 1) : parsed.code);
    }
    case 'bybit': {
      const market = parseBybitTicker(parsed.code);
      return dollarBase(market.base, market.quote);
    }
    case 'okx': {
      const inst = parseOkxInstId(parsed.code);
      return dollarBase(inst.base, inst.quote);
    }
    case 'binance': {
      const { base, quote } = splitBinanceSymbol(parsed.code);
      return dollarBase(base, quote);
    }
    case 'tv': {
      const pair = tvCryptoPair(id);
      return pair ? dollarBase(pair.base, pair.quote) : null;
    }
    default:
      return null;
  }
}

// --- what is kept ---------------------------------------------------------------------------------------------

/** One entry under the cache prefix: local to this browser, never synced to the account (src/shared/sync.ts). */
const STORE_KEY = 'openview_cache_v1_derivs';
const SNAPSHOTS_KEPT = 12;
const NAMES_KEPT = 300;
/** A venue's name for a coin is trusted for a week; that it has none is asked again after a day. */
const NAME_FOUND_MS = 7 * DAY;
const NAME_NONE_MS = DAY;
/** A venue that fails keeps its last reading in the sums for this long, so the total does not jump on one failure. */
const KEEP_FAILED_MS = 30 * MINUTE;
/** A kept snapshot is shown while the new one loads if it is not older than this. */
const SHOW_KEPT_MS = 3 * DERIVS_REFRESH_MS;
/** The symbol must stay this long before anything is asked. */
const SETTLE_MS = 700;
/** A venue left out for its request budget is asked again no sooner than this after the reading: each try may cost a request. */
const RETRY_MIN_MS = 15_000;

interface KeptName {
  name: string | null;
  at: number;
}

interface Kept {
  snapshots: Record<string, DerivsSnapshot>;
  names: Record<string, KeptName>;
}

let kept: Kept | null = null;

function store(): Kept {
  if (kept) return kept;
  kept = { snapshots: {}, names: {} };
  try {
    const parsed = JSON.parse(localStorage.getItem(STORE_KEY) || 'null') as Partial<Kept> | null;
    if (parsed && typeof parsed.snapshots === 'object' && parsed.snapshots && typeof parsed.names === 'object' && parsed.names) {
      kept = { snapshots: parsed.snapshots, names: parsed.names };
    }
  } catch {
    /* no storage, or a broken entry: this page starts empty */
  }
  return kept;
}

/** The newest `limit` entries of a record by their `at`. */
function newest<T extends { at: number }>(entries: Record<string, T>, limit: number): Record<string, T> {
  const sorted = Object.entries(entries).sort((a, b) => b[1].at - a[1].at);
  return sorted.length > limit ? Object.fromEntries(sorted.slice(0, limit)) : entries;
}

function save(): void {
  const current = store();
  current.snapshots = newest(current.snapshots, SNAPSHOTS_KEPT);
  current.names = newest(current.names, NAMES_KEPT);
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(current));
  } catch {
    /* the quota, or no storage: the copy in memory serves this page */
  }
}

/** Requests made for the block since the page loaded, per venue (`box`: the box service). The checks read it. */
const counts: Record<DerivsVenue | 'box', number> = { binance: 0, bybit: 0, okx: 0, hyperliquid: 0, box: 0 };

// --- asking ---------------------------------------------------------------------------------------------------

/** Another coin is shown by now: the load stops where it is, and what it already read stays in its caches. */
class Superseded extends Error {}

/** Called before every request of a load; throws once its coin is no longer the one shown. */
type Proceed = () => void;

interface Answer {
  status: number;
  body: unknown;
}

async function ask(host: NetHost, venue: DerivsVenue, url: string): Promise<Answer> {
  const { response } = await netRequest(host, url, undefined, { background: true });
  counts[venue] += 1;
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function askBox(path: string): Promise<unknown> {
  counts.box += 1;
  const response = await boxFetch('markets', path);
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok || !body) throw new Error(body?.error || `The box service returned ${response.status}`);
  return body;
}

/**
 * The venue's perpetual of the coin: `read` is tried with each name the venue may use until one answers (null means
 * "no such symbol", anything else wrong throws), and the name that answered, or that none did, is remembered.
 */
async function firstListed<T>(venue: DerivsVenue, coin: string, read: (symbol: string) => Promise<T | null>): Promise<{ symbol: string; value: T } | null> {
  const key = `${venue}:${coin}`;
  const known = store().names[key];
  const fresh = known && Date.now() - known.at < (known.name ? NAME_FOUND_MS : NAME_NONE_MS) ? known : null;
  if (fresh && fresh.name === null) return null;
  for (const symbol of fresh?.name ? [fresh.name] : venueSymbolCandidates(venue, coin)) {
    const value = await read(symbol);
    if (value === null) continue;
    if (!fresh) {
      store().names[key] = { name: symbol, at: Date.now() };
      save();
    }
    return { symbol, value };
  }
  // Not listed, or no longer under the remembered name (the next look, a day on, tries every name again).
  store().names[key] = { name: null, at: Date.now() };
  save();
  return null;
}

interface Hourly {
  value: unknown;
  /** Time of the newest sample in `value`; 0 when it holds none. */
  last: number;
  triedAt: number;
}

const hourly = new Map<string, Hourly>();

/**
 * A number the venue renews once an hour (the open interest of past hours, a long/short ratio): asked again only
 * when its next sample is due. It is the lesser part of a reading, so a failure costs the number, not the venue:
 * what was kept is returned (null when nothing was), and it is asked again ten minutes on at the earliest; a spent
 * request budget is no try at all, the next refresh asks.
 */
async function hourlyKept<T>(key: string, sampleTime: (value: T) => number, load: () => Promise<T>): Promise<T | null> {
  const had = hourly.get(key);
  if (had && Date.now() < oiDueAt(had.last, HOUR, had.triedAt)) return had.value as T | null;
  const triedAt = Date.now();
  try {
    const value = await load();
    hourly.set(key, { value, last: sampleTime(value), triedAt });
    return value;
  } catch (err) {
    if (err instanceof Superseded) throw err;
    if (!(err instanceof NetBusyError)) hourly.set(key, { value: had?.value ?? null, last: had?.last ?? 0, triedAt });
    return (had?.value ?? null) as T | null;
  } finally {
    if (hourly.size > 240) for (const [k, entry] of hourly) if (Date.now() - entry.triedAt > 3 * HOUR) hourly.delete(k);
  }
}

const lastTime = (rows: TimedValue[]): number => (rows.length ? rows[rows.length - 1][0] : 0);

// --- the four venues ------------------------------------------------------------------------------------------

const FAPI = 'https://fapi.binance.com';
const BYBIT = 'https://api.bybit.com/v5/market';
const OKX = 'https://www.okx.com/api/v5/public';

/** Hours between two funding payments of the Binance perpetuals that do not pay every 8 hours; null when the list cannot be read. */
function binanceFundingHours(): Promise<Record<string, number> | null> {
  return cached<Record<string, number>>('binancef-funding-hours', 6 * HOUR, async () => {
    const { status, body } = await ask('binancef', 'binance', `${FAPI}/fapi/v1/fundingInfo`);
    if (status !== 200) throw new Error(`Binance Futures returned ${status}`);
    return parseBinanceFundingHours(body);
  }).catch(() => null);
}

async function readBinance(coin: string, proceed: Proceed): Promise<VenueReading | null> {
  const listed = await firstListed('binance', coin, async (symbol) => {
    proceed();
    const { status, body } = await ask('binancef', 'binance', `${FAPI}/fapi/v1/premiumIndex?symbol=${encodeURIComponent(symbol)}`);
    // 400 (-1121): not a symbol of the futures market.
    if (status === 400) return null;
    const mark = status === 200 ? parseBinanceMark(body) : null;
    if (!mark) throw new Error(`Binance Futures returned ${status}`);
    return mark;
  });
  if (!listed) return null;
  const { symbol, value: mark } = listed;
  const query = `symbol=${encodeURIComponent(symbol)}`;
  proceed();
  const open = await ask('binancef', 'binance', `${FAPI}/fapi/v1/openInterest?${query}`);
  const contracts = open.status === 200 ? parseBinanceOpenInterest(open.body) : null;
  if (contracts === null) throw new Error(`Binance Futures returned ${open.status}`);
  const at = Date.now();
  const oiUsd = contracts * mark.markPrice;
  const hourlyJson = async (statistic: string, rows: number): Promise<unknown> => {
    proceed();
    const { status, body } = await ask('binancef', 'binance', `${FAPI}/futures/data/${statistic}?${query}&period=1h&limit=${rows}`);
    if (status !== 200) throw new Error(`Binance Futures returned ${status}`);
    return body;
  };
  const history = await hourlyKept(`binance:${symbol}:oi`, lastTime, async () => parseBinanceOiHistory(await hourlyJson('openInterestHist', DERIVS_HISTORY_ROWS)));
  const accounts = await hourlyKept(`binance:${symbol}:accounts`, (ratio) => ratio?.at ?? 0, async () => parseBinanceRatio(await hourlyJson('globalLongShortAccountRatio', 1)));
  const top = await hourlyKept(`binance:${symbol}:top`, (ratio) => ratio?.at ?? 0, async () => parseBinanceRatio(await hourlyJson('topLongShortPositionRatio', 1)));
  proceed();
  // Without the list of intervals a yearly rate would be a guess for the perpetuals that pay every 4 hours.
  const intervals = await binanceFundingHours();
  const ago = oiAgoFromUsdHistory(history ?? [], at, oiUsd);
  return {
    venue: 'binance',
    symbol,
    at,
    oiUsd,
    oiUsd1hAgo: ago.h1,
    oiUsd24hAgo: ago.h24,
    funding: intervals ? mark.funding : null,
    fundingIntervalHours: intervals?.[symbol] ?? BINANCE_FUNDING_HOURS,
    accountsLong: accounts?.long ?? null,
    accountsAt: accounts?.at ?? null,
    topLong: top?.long ?? null,
    topAt: top?.at ?? null,
  };
}

async function readBybit(coin: string, proceed: Proceed): Promise<VenueReading | null> {
  const listed = await firstListed('bybit', coin, async (symbol) => {
    proceed();
    const { status, body } = await ask('bybit', 'bybit', `${BYBIT}/tickers?category=linear&symbol=${encodeURIComponent(symbol)}`);
    if (status !== 200) throw new Error(`Bybit returned ${status}`);
    const answer = body as { retCode?: number; retMsg?: string } | null;
    const ticker = parseBybitLinearTicker(body);
    // 10001: Bybit has no such perpetual.
    if (!ticker && answer?.retCode !== 0 && answer?.retCode !== 10001) throw new Error(`Bybit: ${answer?.retMsg || 'no answer'}`);
    return ticker;
  });
  if (!listed) return null;
  const { symbol, value: ticker } = listed;
  const at = Date.now();
  const hourlyJson = async (statistic: string): Promise<unknown> => {
    proceed();
    const { status, body } = await ask('bybit', 'bybit', `${BYBIT}/${statistic}&category=linear&symbol=${encodeURIComponent(symbol)}`);
    if (status !== 200 || (body as { retCode?: number } | null)?.retCode !== 0) throw new Error(`Bybit returned ${status}`);
    return body;
  };
  const history = await hourlyKept(`bybit:${symbol}:oi`, lastTime, async () => parseBybitOiHistory(await hourlyJson(`open-interest?intervalTime=1h&limit=${DERIVS_HISTORY_ROWS}`)));
  const accounts = await hourlyKept(`bybit:${symbol}:accounts`, (ratio) => ratio?.at ?? 0, async () => parseBybitRatio(await hourlyJson('account-ratio?period=1h&limit=1')));
  const ago = bybitOiAgo(history ?? [], ticker, at);
  return {
    venue: 'bybit',
    symbol,
    at,
    oiUsd: ticker.oiUsd,
    oiUsd1hAgo: ago.h1,
    oiUsd24hAgo: ago.h24,
    funding: ticker.funding,
    fundingIntervalHours: ticker.fundingIntervalHours,
    accountsLong: accounts?.long ?? null,
    accountsAt: accounts?.at ?? null,
    topLong: null,
    topAt: null,
  };
}

/** OKX answers 200 with a code of its own: 51000 / 51001 mean it has no such instrument. */
function okxUnknown(body: unknown): boolean {
  const code = (body as { code?: string } | null)?.code;
  return code === '51000' || code === '51001';
}

async function readOkx(coin: string, proceed: Proceed): Promise<VenueReading | null> {
  const listed = await firstListed('okx', coin, async (instId) => {
    proceed();
    const { status, body } = await ask('okx', 'okx', `${OKX}/open-interest?instType=SWAP&instId=${encodeURIComponent(instId)}`);
    if (status !== 200) throw new Error(`OKX returned ${status}`);
    const open = parseOkxOpenInterest(body);
    if (!open && !okxUnknown(body) && (body as { code?: string } | null)?.code !== '0') throw new Error(`OKX: ${(body as { msg?: string } | null)?.msg || 'no answer'}`);
    return open;
  });
  if (!listed) return null;
  const { symbol: instId, value: open } = listed;
  const at = Date.now();
  proceed();
  const rate = await ask('okx', 'okx', `${OKX}/funding-rate?instId=${encodeURIComponent(instId)}`);
  if (rate.status !== 200) throw new Error(`OKX returned ${rate.status}`);
  const funding = parseOkxFunding(rate.body);
  // The statistics have no CORS headers: the box fetches them (server/alerts/oi.ts), once an hour at most.
  const stats = await hourlyKept(
    `okx:${instId}:stats`,
    (value) => (value.oi.length ? value.oi[value.oi.length - 1][0] : 0),
    async () => {
      proceed();
      return parseOkxBoxDerivs(await askBox(`/api/oi/okx-derivs?instId=${encodeURIComponent(instId)}`));
    }
  );
  const ago = oiAgoFromUsdHistory((stats?.oi ?? []).map((row): TimedValue => [row[0], row[2]]), at, open.oiUsd);
  return {
    venue: 'okx',
    symbol: instId,
    at,
    oiUsd: open.oiUsd,
    oiUsd1hAgo: ago.h1,
    oiUsd24hAgo: ago.h24,
    funding: funding?.funding ?? null,
    fundingIntervalHours: funding?.intervalHours ?? 8,
    accountsLong: stats?.ratio ? longShareOfRatio(stats.ratio[1]) : null,
    accountsAt: stats?.ratio ? stats.ratio[0] : null,
    topLong: null,
    topAt: null,
  };
}

async function readHyperliquid(coin: string, proceed: Proceed): Promise<VenueReading | null> {
  proceed();
  // One answer carries every coin of the dex, and the rest of the app reads it too: a copy of the last minutes serves.
  counts.hyperliquid += 1;
  const snapshot = await getHlSnapshot('', DERIVS_REFRESH_MS - MINUTE);
  const name = venueSymbolCandidates('hyperliquid', coin).find((candidate) => snapshot.has(candidate));
  const ctx = name ? snapshot.get(name) : undefined;
  if (!name || !ctx) return null;
  const at = hlSnapshotTime('') || Date.now();
  const oiUsd = ctx.openInterest * ctx.markPx;
  // Hyperliquid has no history: the box records it every 5 minutes for the coins the pages name.
  const recorded = await hourlyKept(`hyperliquid:${name}:history`, lastTime, async () => {
    proceed();
    const body = (await askBox(`/api/oi/hl?coin=${encodeURIComponent(name)}&period=${HOUR}&since=${at - 27 * HOUR}&px=1`)) as { rows?: unknown; watched?: boolean };
    if (body.watched === false) OpenInterest.alsoWatch(name);
    return hlUsdHistory(body.rows);
  });
  const ago = oiAgoFromUsdHistory(recorded ?? [], at, oiUsd);
  return {
    venue: 'hyperliquid',
    symbol: name,
    at,
    oiUsd,
    oiUsd1hAgo: ago.h1,
    oiUsd24hAgo: ago.h24,
    funding: Number.isFinite(ctx.funding) ? ctx.funding : null,
    fundingIntervalHours: HYPERLIQUID_FUNDING_HOURS,
    accountsLong: null,
    accountsAt: null,
    topLong: null,
    topAt: null,
  };
}

const READERS: Record<DerivsVenue, (coin: string, proceed: Proceed) => Promise<VenueReading | null>> = {
  binance: readBinance,
  bybit: readBybit,
  okx: readOkx,
  hyperliquid: readHyperliquid,
};

// --- snapshots --------------------------------------------------------------------------------------------------

/** The coin whose block is on screen (null: none); only its loads may ask. */
let shown: string | null = null;
/** When the block on screen is read next (0: not scheduled). */
let nextAt = 0;
const flights = new Map<string, Promise<DerivsSnapshot>>();

async function load(coin: string): Promise<DerivsSnapshot> {
  const previous = store().snapshots[coin];
  const started = Date.now();
  const proceed: Proceed = () => {
    if (shown !== coin) throw new Superseded();
  };
  /** A venue read within this refresh already (the others are asked again because one had no budget): not asked twice. */
  const readThisRefresh = (venue: DerivsVenue): VenueReading | undefined =>
    previous && !previous.errors[venue] ? previous.readings.find((reading) => reading.venue === venue && started - reading.at < DERIVS_REFRESH_MS - MINUTE) : undefined;
  const settled = await Promise.allSettled(DERIVS_VENUES.map(async (venue) => readThisRefresh(venue) ?? READERS[venue](coin, proceed)));
  if (settled.some((result) => result.status === 'rejected' && result.reason instanceof Superseded)) throw new Superseded();
  const at = Date.now();
  const snapshot: DerivsSnapshot = { coin, at, readings: [], errors: {} };
  settled.forEach((result, index) => {
    const venue = DERIVS_VENUES[index];
    if (result.status === 'fulfilled') {
      if (result.value) snapshot.readings.push(result.value);
      return;
    }
    snapshot.errors[venue] = result.reason instanceof Error ? result.reason.message : String(result.reason);
    if (result.reason instanceof NetBusyError) snapshot.retryAt = Math.max(snapshot.retryAt ?? 0, result.reason.until + 1000, at + RETRY_MIN_MS);
    const last = previous?.readings.find((reading) => reading.venue === venue);
    if (last && at - last.at < KEEP_FAILED_MS) snapshot.readings.push(last);
  });
  store().snapshots[coin] = snapshot;
  // Every venue answered and none lists the coin: remembered, so its block does not come up empty again today.
  if (snapshot.readings.length === 0 && Object.keys(snapshot.errors).length === 0) store().names[unlistedKey(coin)] = { name: null, at };
  else delete store().names[unlistedKey(coin)];
  save();
  return snapshot;
}

const unlistedKey = (coin: string): string => `*:${coin}`;

/** No venue had a perpetual of the coin when it was last looked up, within the last day. */
function unlisted(coin: string): boolean {
  const known = store().names[unlistedKey(coin)];
  return !!known && Date.now() - known.at < NAME_NONE_MS;
}

/** When the coin's kept snapshot is to be read again: 5 minutes on, or as soon as a venue left out for its budget can be asked. */
function dueAt(coin: string): number {
  const had = store().snapshots[coin];
  return had ? Math.min(had.at + DERIVS_REFRESH_MS, had.retryAt ?? Infinity) : 0;
}

/** The coin's snapshot: the kept one until it is due, then a new reading of the venues. */
function get(coin: string): Promise<DerivsSnapshot> {
  const had = store().snapshots[coin];
  if (had && Date.now() < dueAt(coin)) return Promise.resolve(had);
  const flying = flights.get(coin);
  if (flying) return flying;
  const flight = load(coin).finally(() => flights.delete(coin));
  flights.set(coin, flight);
  return flight;
}

/** What is kept of the coin, if it is recent enough to show while a new reading loads. */
function peek(coin: string): DerivsSnapshot | null {
  const had = store().snapshots[coin];
  return had && Date.now() - had.at < SHOW_KEPT_MS ? had : null;
}

/**
 * The block for `coin` is on screen: reads it once the symbol has stayed a moment, then every 5 minutes, and hands
 * each snapshot to `onSnapshot`. A hidden tab asks nothing; it catches up when it is shown again. Returns the stop.
 */
function follow(coin: string, onSnapshot: (snapshot: DerivsSnapshot) => void): () => void {
  let timer = 0;
  let stopped = false;
  shown = coin;
  const schedule = (wait: number): void => {
    window.clearTimeout(timer);
    nextAt = Date.now() + wait;
    timer = window.setTimeout(() => void refresh(), wait);
  };
  /** The time until the kept snapshot is due, and never less than the settle time. */
  const untilDue = (): number => Math.max(SETTLE_MS, dueAt(coin) - Date.now());
  const refresh = async (): Promise<void> => {
    if (stopped) return;
    if (document.hidden) {
      nextAt = 0;
      return;
    }
    try {
      const snapshot = await get(coin);
      if (stopped) return;
      onSnapshot(snapshot);
      schedule(untilDue());
    } catch (err) {
      if (stopped || err instanceof Superseded) return;
      // Nothing could be stored at all: the next try is a whole interval away, never a loop.
      console.warn(`Derivatives of ${coin} could not be read: ${err instanceof Error ? err.message : String(err)}`);
      schedule(DERIVS_REFRESH_MS);
    }
  };
  const onVisibility = (): void => {
    if (!document.hidden && !stopped) schedule(untilDue());
  };
  document.addEventListener('visibilitychange', onVisibility);
  schedule(untilDue());
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    if (shown === coin) {
      shown = null;
      nextAt = 0;
    }
  };
}

export const Derivatives = {
  follow,
  peek,
  unlisted,
  /** Test hook: what the block has asked and kept, and when it reads next. */
  status: () => ({ shown, nextAt, refreshMs: DERIVS_REFRESH_MS, counts: { ...counts }, snapshots: { ...store().snapshots }, names: { ...store().names } }),
  /** Test hook: everything kept is `ms` older, as if that long had passed since the venues were read. */
  age(ms: number): void {
    for (const snapshot of Object.values(store().snapshots)) {
      snapshot.at -= ms;
      if (snapshot.retryAt) snapshot.retryAt -= ms;
      for (const reading of snapshot.readings) reading.at -= ms;
    }
    save();
  },
  /** Test hook: forget every snapshot, name and hourly number kept (memory and localStorage). */
  forget(): void {
    kept = { snapshots: {}, names: {} };
    hourly.clear();
    try {
      localStorage.removeItem(STORE_KEY);
    } catch {
      /* nothing kept */
    }
  },
};
