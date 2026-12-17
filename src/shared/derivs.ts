/**
 * The derivatives block of the symbol details panel: a coin's open interest, funding and long/short split over the
 * four venues OpenView reads (Binance USDT-M, Bybit linear, OKX swap, Hyperliquid perp).
 *
 * Here: how each venue's answers are read and how the readings are put together. Fetching is in
 * src/services/derivatives.ts, the box's part (what a page cannot read from OKX) in server/alerts/oi.ts.
 * No DOM, explicit `.ts` imports only: the unit tests run this file as it is.
 */
import { DAY, HOUR } from './oi.ts';

export type DerivsVenue = 'binance' | 'bybit' | 'okx' | 'hyperliquid';

export const DERIVS_VENUES: readonly DerivsVenue[] = ['binance', 'bybit', 'okx', 'hyperliquid'];

export const DERIVS_VENUE_LABELS: Record<DerivsVenue, string> = { binance: 'Binance', bybit: 'Bybit', okx: 'OKX', hyperliquid: 'Hyperliquid' };

/** The block is read again this often, and only while it is shown. */
export const DERIVS_REFRESH_MS = 5 * 60_000;

/** Funding is shown per 8 hours, the interval of most exchange perpetuals (and of the usual OI-weighted figure). */
export const FUNDING_DISPLAY_HOURS = 8;

/** Hourly rows asked of a venue for the change over a day: the day, the running hour and one to spare. */
export const DERIVS_HISTORY_ROWS = 26;

/** A number at an instant, oldest first in a list. */
export type TimedValue = [time: number, value: number];

/** One venue's perpetual of the coin, as read at `at`. */
export interface VenueReading {
  venue: DerivsVenue;
  /** The perpetual as the venue names it: "BTCUSDT", "BTC-USDT-SWAP", "BTC", "1000PEPEUSDT". */
  symbol: string;
  /** When the venue was read (ms). */
  at: number;
  /** Open interest now in dollars: contracts x mark price. */
  oiUsd: number;
  /** The same an hour and a day before `at`; null without history that far back. */
  oiUsd1hAgo: number | null;
  oiUsd24hAgo: number | null;
  /** Funding rate of the running interval as a fraction (0.0001 = 0.01 %); null when the venue gave none. */
  funding: number | null;
  /** Length of the venue's funding interval for this perpetual, in hours. */
  fundingIntervalHours: number;
  /** Share of the accounts holding a position that are net long (0..1), and when it was measured; null where the venue publishes none. */
  accountsLong: number | null;
  accountsAt: number | null;
  /** Binance only: the long share of its top traders' positions. */
  topLong: number | null;
  topAt: number | null;
}

export interface OiChange {
  /** Percent. */
  pct: number;
  /** The venues it is measured over: the ones with history that far back. */
  venues: DerivsVenue[];
}

export interface DerivsSummary {
  /** Sum of the venues' open interest in dollars. */
  oiUsd: number;
  venues: Array<{ venue: DerivsVenue; oiUsd: number; share: number; at: number }>;
  change1h: OiChange | null;
  change24h: OiChange | null;
  funding: {
    /** The average weighted by open interest, as a fraction per 8 hours and per year. */
    per8h: number;
    annual: number;
    venues: Array<{ venue: DerivsVenue; rate: number; intervalHours: number; annual: number }>;
  } | null;
  /** Accounts net long (0..1), weighted by each venue's open interest. */
  accounts: { long: number; venues: Array<{ venue: DerivsVenue; long: number; at: number | null }> } | null;
  topTraders: { long: number; at: number | null } | null;
}

const toNumber = (value: unknown): number => (typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
const isPositive = (n: number): boolean => Number.isFinite(n) && n > 0;
const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

// --- time series ---------------------------------------------------------------------------------------------

/**
 * The value at `time`, on the straight line between the two samples around it. Null before the first sample, after
 * the last one, or across a hole of more than `maxGapMs`: nothing is guessed where the history is missing.
 */
export function valueAt(points: TimedValue[], time: number, maxGapMs = 3 * HOUR): number | null {
  if (points.length === 0 || time < points[0][0] || time > points[points.length - 1][0]) return null;
  for (let i = points.length - 1; i >= 0; i--) {
    const [t0, v0] = points[i];
    if (t0 > time) continue;
    if (t0 === time || i === points.length - 1) return v0;
    const [t1, v1] = points[i + 1];
    if (t1 - t0 > maxGapMs) return null;
    return v0 + ((v1 - v0) * (time - t0)) / (t1 - t0);
  }
  return null;
}

const byTime = (a: TimedValue, b: TimedValue): number => a[0] - b[0];

/** Dollar open interest an hour and a day before the reading, from the venue's own dollar history. */
export function oiAgoFromUsdHistory(history: TimedValue[], at: number, oiUsd: number): { h1: number | null; h24: number | null } {
  const points = history.filter((p) => p[0] < at).concat([[at, oiUsd]]);
  return { h1: valueAt(points, at - HOUR), h24: valueAt(points, at - DAY) };
}

// --- funding and ratios ---------------------------------------------------------------------------------------

/** A funding rate paid every `intervalHours` as a yearly rate (simple, not compounded, as the exchanges quote it). */
export function annualFunding(rate: number, intervalHours: number): number {
  return rate * (24 / intervalHours) * 365;
}

/** OKX gives accounts long per account short: 2.16 is 68.4 % long. */
export function longShareOfRatio(longPerShort: number): number | null {
  return Number.isFinite(longPerShort) && longPerShort >= 0 ? longPerShort / (1 + longPerShort) : null;
}

// --- Binance USDT-M -------------------------------------------------------------------------------------------

/** `fapi/v1/premiumIndex`: the mark price and the funding rate of the running interval. */
export function parseBinanceMark(body: unknown): { markPrice: number; funding: number | null } | null {
  const data = record(body);
  const markPrice = toNumber(data?.markPrice);
  if (!data || !isPositive(markPrice)) return null;
  const funding = toNumber(data.lastFundingRate);
  return { markPrice, funding: Number.isFinite(funding) ? funding : null };
}

/** `fapi/v1/openInterest`: contracts open now. */
export function parseBinanceOpenInterest(body: unknown): number | null {
  const contracts = toNumber(record(body)?.openInterest);
  return Number.isFinite(contracts) && contracts >= 0 ? contracts : null;
}

/** `futures/data/openInterestHist`: the dollar value at each hour, oldest first. */
export function parseBinanceOiHistory(body: unknown): TimedValue[] {
  if (!Array.isArray(body)) return [];
  const out: TimedValue[] = [];
  for (const item of body) {
    const row = record(item);
    const time = toNumber(row?.timestamp);
    const usd = toNumber(row?.sumOpenInterestValue);
    if (isPositive(time) && isPositive(usd)) out.push([time, usd]);
  }
  return out.sort(byTime);
}

/** `futures/data/globalLongShortAccountRatio` and `topLongShortPositionRatio`: the newest row's long share. */
export function parseBinanceRatio(body: unknown): { long: number; at: number } | null {
  if (!Array.isArray(body)) return null;
  let newest: { long: number; at: number } | null = null;
  for (const item of body) {
    const row = record(item);
    const long = toNumber(row?.longAccount);
    const at = toNumber(row?.timestamp);
    if (!(long >= 0 && long <= 1) || !isPositive(at)) continue;
    if (!newest || at > newest.at) newest = { long, at };
  }
  return newest;
}

/** `fapi/v1/fundingInfo` lists only the perpetuals whose interval is not Binance's usual 8 hours. */
export function parseBinanceFundingHours(body: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!Array.isArray(body)) return out;
  for (const item of body) {
    const row = record(item);
    const hours = toNumber(row?.fundingIntervalHours);
    if (typeof row?.symbol === 'string' && isPositive(hours)) out[row.symbol] = hours;
  }
  return out;
}

export const BINANCE_FUNDING_HOURS = 8;

// --- Bybit linear ---------------------------------------------------------------------------------------------

export interface BybitLinearTicker {
  contracts: number;
  oiUsd: number;
  funding: number | null;
  fundingIntervalHours: number;
  /** The last price an hour and a day ago, as Bybit's ticker carries them. */
  price1hAgo: number | null;
  price24hAgo: number | null;
}

/** `v5/market/tickers?category=linear&symbol=`: null when Bybit has no such perpetual. */
export function parseBybitLinearTicker(body: unknown): BybitLinearTicker | null {
  const data = record(body);
  const list = record(data?.result)?.list;
  const row = Array.isArray(list) ? record(list[0]) : null;
  if (!data || data.retCode !== 0 || !row) return null;
  const contracts = toNumber(row.openInterest);
  const markPrice = toNumber(row.markPrice);
  if (!(contracts >= 0) || !isPositive(markPrice)) return null;
  const value = toNumber(row.openInterestValue);
  const funding = toNumber(row.fundingRate);
  const hours = toNumber(row.fundingIntervalHour);
  const price1h = toNumber(row.prevPrice1h);
  const price24h = toNumber(row.prevPrice24h);
  return {
    contracts,
    oiUsd: isPositive(value) ? value : contracts * markPrice,
    funding: Number.isFinite(funding) ? funding : null,
    fundingIntervalHours: isPositive(hours) ? hours : 8,
    price1hAgo: isPositive(price1h) ? price1h : null,
    price24hAgo: isPositive(price24h) ? price24h : null,
  };
}

/** `v5/market/open-interest`: contracts at each hour, oldest first. */
export function parseBybitOiHistory(body: unknown): TimedValue[] {
  const list = record(record(body)?.result)?.list;
  if (!Array.isArray(list)) return [];
  const out: TimedValue[] = [];
  for (const item of list) {
    const row = record(item);
    const time = toNumber(row?.timestamp);
    const contracts = toNumber(row?.openInterest);
    if (isPositive(time) && contracts >= 0) out.push([time, contracts]);
  }
  return out.sort(byTime);
}

/** `v5/market/account-ratio`: the newest row's share of accounts that are long. */
export function parseBybitRatio(body: unknown): { long: number; at: number } | null {
  const list = record(record(body)?.result)?.list;
  if (!Array.isArray(list)) return null;
  let newest: { long: number; at: number } | null = null;
  for (const item of list) {
    const row = record(item);
    const long = toNumber(row?.buyRatio);
    const at = toNumber(row?.timestamp);
    if (!(long >= 0 && long <= 1) || !isPositive(at)) continue;
    if (!newest || at > newest.at) newest = { long, at };
  }
  return newest;
}

/**
 * Bybit's history is in contracts only: the dollars of an hour and a day ago are those contracts at the price its
 * ticker gives for exactly then.
 */
export function bybitOiAgo(contractHistory: TimedValue[], ticker: BybitLinearTicker, at: number): { h1: number | null; h24: number | null } {
  const points = contractHistory.filter((p) => p[0] < at).concat([[at, ticker.contracts]]);
  const usdAgo = (ago: number, price: number | null): number | null => {
    const contracts = valueAt(points, at - ago);
    return contracts === null || price === null ? null : contracts * price;
  };
  return { h1: usdAgo(HOUR, ticker.price1hAgo), h24: usdAgo(DAY, ticker.price24hAgo) };
}

// --- OKX swap -------------------------------------------------------------------------------------------------

/** `public/open-interest`: null when OKX has no such swap. */
export function parseOkxOpenInterest(body: unknown): { oiUsd: number } | null {
  const data = record(body);
  const row = Array.isArray(data?.data) ? record(data.data[0]) : null;
  const oiUsd = toNumber(row?.oiUsd);
  if (!data || data.code !== '0' || !row || !(oiUsd >= 0)) return null;
  return { oiUsd };
}

/** `public/funding-rate`: the rate of the running interval and the interval's length (the time between two settlements). */
export function parseOkxFunding(body: unknown): { funding: number; intervalHours: number } | null {
  const data = record(body);
  const row = Array.isArray(data?.data) ? record(data.data[0]) : null;
  const funding = toNumber(row?.fundingRate);
  if (!data || data.code !== '0' || !row || !Number.isFinite(funding)) return null;
  const hours = (toNumber(row.nextFundingTime) - toNumber(row.fundingTime)) / HOUR;
  return { funding, intervalHours: isPositive(hours) && hours <= 24 ? hours : 8 };
}

/** What the box serves of OKX's contract statistics (no CORS headers there): `GET /api/oi/okx-derivs`. */
export interface OkxBoxDerivs {
  /** Hourly `[time, base coin, dollars]`, oldest first. */
  oi: Array<[number, number, number]>;
  /** The newest `[time, accounts long per account short]`. */
  ratio: TimedValue | null;
}

export function parseOkxBoxDerivs(body: unknown): OkxBoxDerivs {
  const data = record(body);
  const oi: Array<[number, number, number]> = [];
  if (Array.isArray(data?.oi)) {
    for (const row of data.oi) {
      if (Array.isArray(row) && isPositive(toNumber(row[0])) && toNumber(row[2]) >= 0) oi.push([toNumber(row[0]), toNumber(row[1]), toNumber(row[2])]);
    }
  }
  const ratio = Array.isArray(data?.ratio) && isPositive(toNumber(data.ratio[0])) && toNumber(data.ratio[1]) >= 0 ? ([toNumber(data.ratio[0]), toNumber(data.ratio[1])] as TimedValue) : null;
  return { oi: oi.sort((a, b) => a[0] - b[0]), ratio };
}

// --- Hyperliquid ----------------------------------------------------------------------------------------------

export const HYPERLIQUID_FUNDING_HOURS = 1;

/** The box's recording `[time, contracts, mark price]` as dollars; samples from before the mark was recorded are left out. */
export function hlUsdHistory(rows: unknown): TimedValue[] {
  if (!Array.isArray(rows)) return [];
  const out: TimedValue[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const [time, contracts, markPrice] = [toNumber(row[0]), toNumber(row[1]), toNumber(row[2])];
    if (isPositive(time) && contracts >= 0 && isPositive(markPrice)) out.push([time, contracts * markPrice]);
  }
  return out.sort(byTime);
}

// --- names ----------------------------------------------------------------------------------------------------

/**
 * The coin a market's base names: exchanges list cheap coins per 1000 ("1000PEPE", Bybit's "SHIB1000", Hyperliquid's
 * "kPEPE"), and all of them are PEPE's or SHIB's perpetual. Null for what is not a plain coin name.
 */
export function derivsCoinOfBase(base: string): string | null {
  let coin = base.trim();
  // Hyperliquid's own spelling keeps its case: "kPEPE" is 1000 PEPE, "KAVA" is a coin.
  if (/^k[A-Z0-9]+$/.test(coin)) coin = coin.slice(1);
  coin = coin.toUpperCase().replace(/^10{3,}(?=[A-Z])/, '').replace(/^([A-Z]+)1000$/, '$1');
  return /^[A-Z0-9]{1,16}$/.test(coin) ? coin : null;
}

/** The names a venue may list the coin's dollar perpetual under, the likeliest first. */
export function venueSymbolCandidates(venue: DerivsVenue, coin: string): string[] {
  switch (venue) {
    case 'binance':
      return [`${coin}USDT`, `1000${coin}USDT`];
    case 'bybit':
      return coin === 'SHIB' ? ['SHIB1000USDT'] : [`${coin}USDT`, `1000${coin}USDT`];
    case 'okx':
      return [`${coin}-USDT-SWAP`];
    case 'hyperliquid':
      return [coin, `k${coin}`];
  }
}

// --- the block's numbers --------------------------------------------------------------------------------------

function weightedMean<T>(items: T[], value: (item: T) => number, weight: (item: T) => number): number | null {
  let sum = 0;
  let total = 0;
  for (const item of items) {
    sum += value(item) * weight(item);
    total += weight(item);
  }
  return total > 0 ? sum / total : null;
}

function oiChange(readings: VenueReading[], ago: (r: VenueReading) => number | null): OiChange | null {
  const known = readings.filter((r) => isPositive(ago(r) ?? NaN));
  const before = known.reduce((sum, r) => sum + (ago(r) as number), 0);
  if (!(before > 0)) return null;
  const now = known.reduce((sum, r) => sum + r.oiUsd, 0);
  return { pct: (now / before - 1) * 100, venues: known.map((r) => r.venue) };
}

/**
 * The block's numbers from the venues that answered. Open interest is their sum; its change compares the sum now
 * with the sum then over the venues that have both; funding and the accounts' long share are averages weighted by
 * each venue's open interest. Null when no venue has any open interest.
 */
export function summariseDerivs(readings: VenueReading[]): DerivsSummary | null {
  const ordered = DERIVS_VENUES.map((venue) => readings.find((r) => r.venue === venue)).filter((r): r is VenueReading => !!r && r.oiUsd >= 0);
  const oiUsd = ordered.reduce((sum, r) => sum + r.oiUsd, 0);
  if (!(oiUsd > 0)) return null;
  const usdWeight = (r: VenueReading): number => r.oiUsd;

  const funded = ordered.filter((r) => r.funding !== null && isPositive(r.fundingIntervalHours));
  const annual = weightedMean(funded, (r) => annualFunding(r.funding as number, r.fundingIntervalHours), usdWeight);
  const counted = ordered.filter((r) => r.accountsLong !== null);
  const long = weightedMean(counted, (r) => r.accountsLong as number, usdWeight);
  const top = ordered.find((r) => r.topLong !== null);

  return {
    oiUsd,
    venues: ordered.map((r) => ({ venue: r.venue, oiUsd: r.oiUsd, share: r.oiUsd / oiUsd, at: r.at })),
    change1h: oiChange(ordered, (r) => r.oiUsd1hAgo),
    change24h: oiChange(ordered, (r) => r.oiUsd24hAgo),
    funding:
      annual === null
        ? null
        : {
            per8h: (annual / 365 / 24) * FUNDING_DISPLAY_HOURS,
            annual,
            venues: funded.map((r) => ({ venue: r.venue, rate: r.funding as number, intervalHours: r.fundingIntervalHours, annual: annualFunding(r.funding as number, r.fundingIntervalHours) })),
          },
    accounts: long === null ? null : { long, venues: counted.map((r) => ({ venue: r.venue, long: r.accountsLong as number, at: r.accountsAt })) },
    topTraders: top ? { long: top.topLong as number, at: top.topAt } : null,
  };
}
