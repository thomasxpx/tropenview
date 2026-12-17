import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  annualFunding,
  bybitOiAgo,
  derivsCoinOfBase,
  hlUsdHistory,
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
  summariseDerivs,
  valueAt,
  venueSymbolCandidates,
  type DerivsVenue,
  type TimedValue,
  type VenueReading,
} from '../../../src/shared/derivs.ts';
import { DAY, HOUR, MINUTE } from '../../../src/shared/oi.ts';

/** What the venues answered for BTC one afternoon (their public APIs, trimmed). */
const venues = JSON.parse(readFileSync(new URL('./derivs-venues.json', import.meta.url), 'utf8'));
const T0 = Date.UTC(2026, 10, 19, 12, 0, 0);
const near = (actual: number | null | undefined, expected: number, tolerance = 1e-9): void => {
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${actual} is not ${expected}`);
};

function reading(venue: DerivsVenue, oiUsd: number, more: Partial<VenueReading> = {}): VenueReading {
  return { venue, symbol: 'BTC', at: T0, oiUsd, oiUsd1hAgo: null, oiUsd24hAgo: null, funding: null, fundingIntervalHours: 8, accountsLong: null, accountsAt: null, topLong: null, topAt: null, ...more };
}

test("Binance's answers: mark price with the running funding rate, contracts, the hourly dollar history, the two ratios, the funding intervals", () => {
  assert.deepEqual(parseBinanceMark(venues.binance.premiumIndex), { markPrice: 61619.89287681, funding: 0.0000487 });
  assert.equal(parseBinanceOpenInterest(venues.binance.openInterest), 92231.575);
  assert.deepEqual(parseBinanceOiHistory(venues.binance.openInterestHist), [[1795410000000, 5597045141.0226], [1795413600000, 5681501324.316871]]);
  assert.deepEqual(parseBinanceRatio(venues.binance.globalLongShortAccountRatio), { long: 0.675, at: 1795413600000 });
  assert.deepEqual(parseBinanceRatio(venues.binance.topLongShortPositionRatio), { long: 0.6292, at: 1795413600000 });
  // Only the perpetuals that do not pay every 8 hours are listed.
  assert.deepEqual(parseBinanceFundingHours(venues.binance.fundingInfo), { GTCUSDT: 4, LPTUSDT: 4 });
  // What a symbol the futures market does not have answers.
  assert.equal(parseBinanceMark(venues.binance.unknown), null);
  assert.equal(parseBinanceOpenInterest(venues.binance.unknown), null);
  assert.deepEqual(parseBinanceOiHistory(venues.binance.unknown), []);
  assert.equal(parseBinanceRatio([]), null);
});

test("Bybit's answers: one ticker carries open interest, funding with its interval and the prices of an hour and a day ago", () => {
  assert.deepEqual(parseBybitLinearTicker(venues.bybit.tickers), { contracts: 67913.564, oiUsd: 4185438244.4, funding: 0.000051, fundingIntervalHours: 8, price1hAgo: 61321.9, price24hAgo: 59070.6 });
  // Newest first on the wire, oldest first here.
  assert.deepEqual(parseBybitOiHistory(venues.bybit.openInterest), [[1795410000000, 68125.429], [1795413600000, 67898.083]]);
  assert.deepEqual(parseBybitRatio(venues.bybit.accountRatio), { long: 0.7009, at: 1795413600000 });
  assert.equal(parseBybitLinearTicker(venues.bybit.unknown), null);
  assert.deepEqual(parseBybitOiHistory(venues.bybit.unknown), []);
  assert.equal(parseBybitRatio(venues.bybit.unknown), null);
});

test("OKX's answers: open interest in dollars, the funding rate with the interval between two settlements, and what the box passes on", () => {
  assert.deepEqual(parseOkxOpenInterest(venues.okx.openInterest), { oiUsd: 1976413838.1825681 });
  // 1795420800000 to 1795449600000 is 8 hours.
  assert.deepEqual(parseOkxFunding(venues.okx.fundingRate), { funding: 0.0000236563949623, intervalHours: 8 });
  assert.equal(parseOkxOpenInterest(venues.okx.unknown), null);
  assert.equal(parseOkxFunding(venues.okx.unknown), null);
  // A swap that settles every 4 hours.
  const fourHours = { code: '0', data: [{ fundingRate: '-0.0002', fundingTime: String(T0), nextFundingTime: String(T0 + 4 * HOUR) }] };
  assert.deepEqual(parseOkxFunding(fourHours), { funding: -0.0002, intervalHours: 4 });
  assert.deepEqual(parseOkxBoxDerivs({ instId: 'BTC-USDT-SWAP', oi: [[T0, 32000, 1.97e9], [T0 - HOUR, 31900, 1.95e9]], ratio: [T0, 1.98], none: false }), { oi: [[T0 - HOUR, 31900, 1.95e9], [T0, 32000, 1.97e9]], ratio: [T0, 1.98] });
  assert.deepEqual(parseOkxBoxDerivs({ error: 'OKX could not be read.' }), { oi: [], ratio: null });
  // 2.16 accounts long per account short.
  near(longShareOfRatio(2.16), 2.16 / 3.16);
  assert.equal(longShareOfRatio(1), 0.5);
  assert.equal(longShareOfRatio(NaN), null);
});

test('funding is annualised by each venue\'s own interval: 0.01 % every 8 hours and 0.00125 % every hour are the same 10.95 % a year', () => {
  near(annualFunding(0.0001, 8), 0.1095);
  near(annualFunding(0.0000125, 1), 0.1095);
  // The same rate paid every 4 hours is twice as much a year.
  near(annualFunding(0.0001, 4), 0.219);
  near(annualFunding(-0.0000455, 8), -0.0498225);
});

test('valueAt reads the line between two samples, and nothing before the first, after the last or across a hole', () => {
  const points: TimedValue[] = [[T0, 100], [T0 + HOUR, 110], [T0 + 2 * HOUR, 90]];
  assert.equal(valueAt(points, T0), 100);
  assert.equal(valueAt(points, T0 + 2 * HOUR), 90);
  near(valueAt(points, T0 + 30 * MINUTE), 105);
  near(valueAt(points, T0 + 105 * MINUTE), 95);
  assert.equal(valueAt(points, T0 - 1), null);
  assert.equal(valueAt(points, T0 + 2 * HOUR + 1), null);
  assert.equal(valueAt([], T0), null);
  // The recorder was down for five hours: no value is made up inside the hole.
  const holed: TimedValue[] = [[T0, 100], [T0 + 5 * HOUR, 200], [T0 + 6 * HOUR, 210]];
  assert.equal(valueAt(holed, T0 + 2 * HOUR), null);
  near(valueAt(holed, T0 + 5.5 * HOUR), 205);
});

test('open interest an hour and a day ago: from a venue\'s dollar history, and for Bybit from its contracts at the price of then', () => {
  const at = T0 + 37 * MINUTE;
  // Hourly dollars from 11:00 the day before to 12:00, rising 1 a hour from 1000; now (12:37) 1100.
  const history: TimedValue[] = Array.from({ length: 26 }, (_, i): TimedValue => [T0 - (25 - i) * HOUR, 1000 + i]);
  const ago = oiAgoFromUsdHistory(history, at, 1100);
  // 11:37 lies between 11:00 (1024) and 12:00 (1025); 12:37 a day before between 12:00 (1001) and 13:00 (1002).
  near(ago.h1, 1024 + 37 / 60);
  near(ago.h24, 1001 + 37 / 60);
  // The last hour is on the line from the 12:00 sample to the reading itself.
  near(oiAgoFromUsdHistory(history, T0 + 90 * MINUTE, 1100).h1, 1025 + ((1100 - 1025) * 30) / 90);
  // History of three hours only: the hour is known, the day is not.
  assert.deepEqual(oiAgoFromUsdHistory(history.slice(-3), at, 1100), { h1: 1024 + 37 / 60, h24: null });
  assert.deepEqual(oiAgoFromUsdHistory([], at, 1100), { h1: null, h24: null });

  const ticker = parseBybitLinearTicker(venues.bybit.tickers)!;
  const contracts: TimedValue[] = Array.from({ length: 26 }, (_, i): TimedValue => [T0 - (25 - i) * HOUR, 60000 + 100 * i]);
  const bybit = bybitOiAgo(contracts, ticker, at);
  near(bybit.h1, (62400 + (100 * 37) / 60) * 61321.9);
  near(bybit.h24, (60100 + (100 * 37) / 60) * 59070.6);
  assert.deepEqual(bybitOiAgo(contracts, { ...ticker, price1hAgo: null }, at).h1, null);
});

test('the block adds the venues up: total and shares, the change over the venues that have history, in the order Binance, Bybit, OKX, Hyperliquid', () => {
  const summary = summariseDerivs([
    reading('hyperliquid', 2000),
    reading('okx', 1000, { oiUsd1hAgo: 1000, oiUsd24hAgo: 1250 }),
    reading('binance', 5000, { oiUsd1hAgo: 4900, oiUsd24hAgo: 4000 }),
    reading('bybit', 2000, { oiUsd1hAgo: 2020, oiUsd24hAgo: null }),
  ])!;
  assert.equal(summary.oiUsd, 10000);
  assert.deepEqual(summary.venues.map((v) => [v.venue, v.share]), [['binance', 0.5], ['bybit', 0.2], ['okx', 0.1], ['hyperliquid', 0.2]]);
  // 1h: 8000 now against 7920 then, without Hyperliquid, which has no history.
  near(summary.change1h!.pct, (8000 / 7920 - 1) * 100);
  assert.deepEqual(summary.change1h!.venues, ['binance', 'bybit', 'okx']);
  // 24h: 6000 now against 5250 then, over Binance and OKX.
  near(summary.change24h!.pct, (6000 / 5250 - 1) * 100);
  assert.deepEqual(summary.change24h!.venues, ['binance', 'okx']);
  assert.equal(summariseDerivs([reading('binance', 5000)])!.change1h, null);
  assert.equal(summariseDerivs([]), null);
  assert.equal(summariseDerivs([reading('binance', 0)]), null);
});

test('funding is averaged by open interest after annualising each venue by its own interval, and shown per 8 hours', () => {
  const summary = summariseDerivs([
    reading('binance', 6000, { funding: 0.0001, fundingIntervalHours: 8 }),
    reading('hyperliquid', 4000, { funding: 0.00005, fundingIntervalHours: 1 }),
    // No rate from OKX this time: its open interest counts in the total, not in the average.
    reading('okx', 10000, { funding: null }),
  ])!;
  // Binance 10.95 % a year on 60 %, Hyperliquid 43.8 % a year on 40 %.
  near(summary.funding!.annual, 0.6 * 0.1095 + 0.4 * 0.438);
  near(summary.funding!.per8h, (0.6 * 0.1095 + 0.4 * 0.438) / 365 / 3);
  // Averaging the raw rates as if both were paid every 8 hours would give 0.008 %: a third of the truth.
  assert.ok(summary.funding!.per8h > 2.5 * (0.6 * 0.0001 + 0.4 * 0.00005));
  assert.deepEqual(summary.funding!.venues.map((v) => [v.venue, v.intervalHours]), [['binance', 8], ['hyperliquid', 1]]);
  // A negative market: every venue pays the other way.
  const negative = summariseDerivs([reading('binance', 1000, { funding: -0.0000455, fundingIntervalHours: 8 }), reading('bybit', 1000, { funding: -0.0000455, fundingIntervalHours: 8 })])!;
  near(negative.funding!.annual, -0.0498225);
  near(negative.funding!.per8h, -0.0000455);
  assert.equal(summariseDerivs([reading('okx', 1000)])!.funding, null);
});

test('accounts long or short: the venues that publish it, weighted by their open interest; Hyperliquid counts in open interest only', () => {
  const summary = summariseDerivs([
    reading('binance', 5000, { accountsLong: 0.675, accountsAt: T0, topLong: 0.6292, topAt: T0 }),
    reading('bybit', 3000, { accountsLong: 0.7009, accountsAt: T0 }),
    reading('okx', 2000, { accountsLong: longShareOfRatio(1.98), accountsAt: T0 - HOUR }),
    reading('hyperliquid', 10000),
  ])!;
  near(summary.accounts!.long, (5000 * 0.675 + 3000 * 0.7009 + 2000 * (1.98 / 2.98)) / 10000);
  assert.deepEqual(summary.accounts!.venues.map((v) => v.venue), ['binance', 'bybit', 'okx']);
  assert.deepEqual(summary.topTraders, { long: 0.6292, at: T0 });
  const alone = summariseDerivs([reading('hyperliquid', 10000)])!;
  assert.equal(alone.accounts, null);
  assert.equal(alone.topTraders, null);
});

test('a coin listed per 1000 is the same coin on every venue, and each venue is asked by its own names', () => {
  assert.deepEqual(['BTC', '1000PEPE', 'kPEPE', 'SHIB1000', '10000SATS', 'KAVA', '1INCH', 'eth'].map(derivsCoinOfBase), ['BTC', 'PEPE', 'PEPE', 'SHIB', 'SATS', 'KAVA', '1INCH', 'ETH']);
  assert.deepEqual(['', 'xyz:AAPL', 'BTC-USDT', 'A'.repeat(17)].map(derivsCoinOfBase), [null, null, null, null]);
  assert.deepEqual(venueSymbolCandidates('binance', 'PEPE'), ['PEPEUSDT', '1000PEPEUSDT']);
  assert.deepEqual(venueSymbolCandidates('bybit', 'SHIB'), ['SHIB1000USDT']);
  assert.deepEqual(venueSymbolCandidates('okx', 'BTC'), ['BTC-USDT-SWAP']);
  assert.deepEqual(venueSymbolCandidates('hyperliquid', 'PEPE'), ['PEPE', 'kPEPE']);
});

test("Hyperliquid's recording as dollars: contracts at the mark price recorded beside them; samples without a mark are left out", () => {
  assert.deepEqual(hlUsdHistory([[T0, 30000, 60000], [T0 - HOUR, 31000, 0], [T0 - 2 * HOUR, 29000, 61000], 'x', [T0 - DAY, 28000]]), [[T0 - 2 * HOUR, 29000 * 61000], [T0, 30000 * 60000]]);
  assert.deepEqual(hlUsdHistory(undefined), []);
});
