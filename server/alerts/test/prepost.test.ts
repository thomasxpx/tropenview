import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EXT_TRADE_MAX_LAG_MS,
  compareExtraHours,
  extraHoursChangePct,
  extraHoursOf,
  extraHoursRowsEnabled,
  extraHoursVisibleOn,
  extraHoursWithTrade,
  extraSessionStart,
  formatAdaptiveTime,
  isExtraHoursSession,
  overnightAvailable,
  prePostAvailable,
  prePostBackgroundsOn,
  prePostHours,
  prePostMarks,
  prePostView,
  sessionKindAt,
  symbolHasNightMarket,
  symbolHasPreOrPostMarket,
  tradeInSession,
  type PrePostSettings,
} from '../../../src/shared/prepost.ts';
import { marketStatus } from '../../../src/shared/tvfeed.ts';
import { symbolInfoOf } from '../tvfeedModel.ts';

// --- fixtures -----------------------------------------------------------------------------------------------------

/**
 * NASDAQ:MU as the feed sent it on Friday 2026-11-20 at 07:41 New York (pre-market): `lp` is Thursday's regular
 * close (its `ch` is counted from the close before), `lp_time` the end of Thursday's post-market, 19:59:59.
 */
const PRE = { lp: 690.44, ch: -14.83, chp: -2.1, lp_time: 1795136399, current_session: 'pre_market', rtc: 654.65, rtc_time: 1795178515, rch: -35.79, rchp: -5.18 };
/** The same stock after the bell: the regular close and a post-market price above it. */
const POST = { lp: 668.2, ch: -22.24, chp: -3.22, lp_time: 1795208399, current_session: 'post_market', rtc: 671.05, rtc_time: 1795212000, rch: 2.85, rchp: 0.43 };
/** Closed after the post-market: the feed keeps the last post-market price in `rtc`. */
const CLOSED = { ...POST, current_session: 'out_of_session', rtc_time: 1795222799 };
/** The regular session: no extended price. */
const REGULAR = { lp: 660.1, ch: -30.34, chp: -4.39, lp_time: 1795190000, current_session: 'market', rtc: null, rtc_time: null, rch: null, rchp: null };
/** Overnight (TradingView's MarketStatus.Overnight is "night"): the price is in the `n` fields. */
const NIGHT = { ...POST, current_session: 'night', ntc: 672.5, ntc_time: 1795230000, nch: 4.3, nchp: 0.64 };

/** The subsessions of a NASDAQ stock as `symbol_resolved` lists them (cut to what matters). */
const RESOLVED = {
  name: 'MU',
  type: 'stock',
  timezone: 'America/New_York',
  pricescale: 100,
  session: '0930-1600',
  subsessions: [
    { description: 'Night', id: 'night', private: true, session: '2000-0400', 'session-display': '2000-0400' },
    { description: '24h', id: '24h', private: false, session: '2000-2000', 'session-display': '2000-2000' },
    { description: 'Premarket', id: 'premarket', private: true, session: '0400-0930', 'session-display': '0400-0930' },
    { description: 'Regular Trading Hours', id: 'regular', private: false, session: '0930-1600', 'session-display': '0930-1600' },
    { description: 'Postmarket', id: 'postmarket', private: true, session: '1600-2000', 'session-display': '1600-2000' },
    { description: 'Extended Trading Hours', id: 'extended', private: false, session: '0400-2000', 'session-display': '0400-2000' },
  ],
};
const STOCK = symbolInfoOf('NASDAQ:MU', RESOLVED, null);
/** Facts kept by a page from before the service passed the private stretches on. */
const STOCK_OLD = { ...STOCK, privateSessions: undefined };
/** An index: one session, no extended hours. */
const INDEX = symbolInfoOf('NASDAQ:NDX', { name: 'NDX', type: 'index', timezone: 'America/New_York', subsessions: [{ description: 'Regular Trading Hours', id: 'regular', private: false, session: '0930-1716' }] }, null);
/** A crypto index: no subsessions at all. */
const CRYPTO = symbolInfoOf('CRYPTOCAP:TOTAL', { name: 'TOTAL', type: 'index', timezone: 'Etc/UTC' }, null);

const SETTINGS: PrePostSettings = { label: true, line: true, preMarketColor: '#fb8c00', postMarketColor: '#2962ff', overnightMarketColor: '#8e24aa' };
const daily = { info: STOCK, interval: '1d', sessionId: 'regular' };
const hourRegular = { info: STOCK, interval: '1h', sessionId: 'regular' };
const hourExtended = { info: STOCK, interval: '1h', sessionId: 'extended' };

const ny = (y: number, m: number, d: number, hh: number, mm = 0) => Date.UTC(y, m - 1, d, hh + 5, mm); // November: UTC-5

// --- the quote ----------------------------------------------------------------------------------------------------

test('the service hands the private stretches of the day to the app beside the public sessions', () => {
  assert.deepEqual(STOCK.subsessions?.map((s) => s.id), ['24h', 'regular', 'extended']);
  assert.deepEqual(STOCK.privateSessions, [
    { id: 'night', session: '2000-0400' },
    { id: 'premarket', session: '0400-0930' },
    { id: 'postmarket', session: '1600-2000' },
  ]);
  assert.equal(marketStatus('night'), 'night');
  assert.equal(marketStatus('pre_market'), 'pre_market');
  assert.equal(marketStatus('something'), null);
});

test('extraHoursOf: the price of the session that runs, from rtc before and after the regular hours and ntc overnight', () => {
  assert.deepEqual(extraHoursOf(PRE), { session: 'pre_market', price: 654.65, change: -35.79, changePct: -5.18, time: 1795178515, source: 'tradingview' });
  assert.deepEqual(extraHoursOf(POST), { session: 'post_market', price: 671.05, change: 2.85, changePct: 0.43, time: 1795212000, source: 'tradingview' });
  assert.deepEqual(extraHoursOf(NIGHT), { session: 'night', price: 672.5, change: 4.3, changePct: 0.64, time: 1795230000, source: 'tradingview' });
  // A pre-market in which nothing traded yet: the session is known, its price is not ("No trades").
  assert.deepEqual(extraHoursOf({ ...PRE, rtc: null, rch: null, rchp: null, rtc_time: null }), { session: 'pre_market', price: null, change: null, changePct: null, time: null, source: 'tradingview' });
});

test('extraHoursOf: nothing in the regular session, on a holiday, and when closed although the feed still holds a post-market price', () => {
  assert.equal(extraHoursOf(REGULAR), null);
  assert.equal(extraHoursOf(CLOSED), null);
  assert.equal(extraHoursOf({ ...CLOSED, current_session: 'holiday' }), null);
  assert.equal(extraHoursOf(null), null);
  assert.equal(extraHoursOf({}), null);
  assert.equal(isExtraHoursSession('out_of_session'), false);
  assert.equal(isExtraHoursSession('night'), true);
  // The watchlist's column follows the same rule.
  assert.equal(extraHoursChangePct(PRE), -5.18);
  assert.equal(extraHoursChangePct(NIGHT), 0.64);
  assert.equal(extraHoursChangePct(CLOSED), null);
  assert.equal(extraHoursChangePct(REGULAR), null);
});

// --- the chart ----------------------------------------------------------------------------------------------------

test('prePostView: label, tag, colour and line of a pre-market and a post-market price', () => {
  assert.deepEqual(prePostView(PRE, daily, SETTINGS), { session: 'pre_market', price: 654.65, tag: 'Pre', color: '#fb8c00', label: true, line: true });
  assert.deepEqual(prePostView(POST, daily, SETTINGS), { session: 'post_market', price: 671.05, tag: 'Post', color: '#2962ff', label: true, line: true });
  assert.deepEqual(prePostView(NIGHT, daily, SETTINGS), { session: 'night', price: 672.5, tag: 'Overnight', color: '#8e24aa', label: true, line: true });
  // The two switches of the settings and of the scale's menu.
  assert.deepEqual(prePostView(PRE, daily, { ...SETTINGS, line: false })?.line, false);
  assert.deepEqual(prePostView(PRE, daily, { ...SETTINGS, label: false })?.label, false);
  assert.equal(prePostView(PRE, daily, { ...SETTINGS, label: false, line: false }), null);
  assert.equal(prePostView(PRE, daily, { ...SETTINGS, preMarketColor: '#00ff00' })?.color, '#00ff00');
});

test('prePostView: nothing in the regular session, when closed with a post price, without a price, or in a bar replay', () => {
  assert.equal(prePostView(REGULAR, daily, SETTINGS), null);
  assert.equal(prePostView(CLOSED, daily, SETTINGS), null);
  assert.equal(prePostView({ ...PRE, rtc: null }, daily, SETTINGS), null);
  assert.equal(prePostView(PRE, daily, SETTINGS, true), null);
  assert.equal(prePostView(null, daily, SETTINGS), null);
});

test('extraHoursVisibleOn: days and regular-hours bars show a pre/post price, extended-hours bars hold it already; overnight shows there', () => {
  for (const session of ['pre_market', 'post_market']) {
    assert.equal(extraHoursVisibleOn(session, daily), true);
    assert.equal(extraHoursVisibleOn(session, { ...daily, interval: '1w' }), true);
    assert.equal(extraHoursVisibleOn(session, { ...daily, interval: '1M' }), true);
    assert.equal(extraHoursVisibleOn(session, { ...daily, sessionId: 'extended' }), true, 'days of an extended chart');
    assert.equal(extraHoursVisibleOn(session, hourRegular), true);
    assert.equal(extraHoursVisibleOn(session, { ...hourRegular, interval: '5m' }), true);
    assert.equal(extraHoursVisibleOn(session, hourExtended), false);
  }
  assert.equal(extraHoursVisibleOn('night', hourExtended), true);
  assert.equal(extraHoursVisibleOn('night', hourRegular), true);
  assert.equal(extraHoursVisibleOn('night', { ...hourRegular, sessionId: '24h' }), false);
  assert.equal(extraHoursVisibleOn('night', { ...daily, sessionId: '24h' }), true);
  assert.equal(extraHoursVisibleOn('market', daily), false);
  assert.equal(extraHoursVisibleOn('out_of_session', daily), false);
  // A symbol without subsessions (crypto) never shows one, whatever its quote says.
  assert.equal(extraHoursVisibleOn('pre_market', { info: CRYPTO, interval: '1d', sessionId: 'regular' }), false);
  assert.equal(prePostView(PRE, { info: CRYPTO, interval: '1d', sessionId: 'regular' }, SETTINGS), null);
  assert.equal(prePostView(PRE, hourExtended, SETTINGS), null);
  assert.equal(prePostView(NIGHT, hourExtended, SETTINGS)?.tag, 'Overnight');
});

test('the settings rows and the menu rows exist where the chart can have such a price', () => {
  assert.equal(symbolHasPreOrPostMarket(STOCK), true);
  assert.equal(symbolHasPreOrPostMarket(STOCK_OLD), true, 'public sessions only: regular and extended say it too');
  assert.equal(symbolHasPreOrPostMarket(INDEX), false);
  assert.equal(symbolHasPreOrPostMarket(CRYPTO), false);
  assert.equal(symbolHasPreOrPostMarket(null), false);
  assert.equal(symbolHasNightMarket(STOCK), true);
  assert.equal(symbolHasNightMarket(INDEX), false);

  assert.equal(prePostAvailable(daily), true);
  assert.equal(prePostAvailable(hourRegular), true);
  assert.equal(prePostAvailable(hourExtended), false);
  assert.equal(prePostAvailable({ info: INDEX, interval: '1d', sessionId: 'regular' }), false);
  assert.equal(overnightAvailable(hourExtended), true);
  assert.equal(overnightAvailable(hourRegular), false);
  assert.equal(overnightAvailable(daily), false);
  assert.equal(extraHoursRowsEnabled(daily), true);
  assert.equal(extraHoursRowsEnabled(hourExtended), true, 'the night price on extended bars');
  assert.equal(extraHoursRowsEnabled({ info: INDEX, interval: '1h', sessionId: 'regular' }), false);
  assert.equal(extraHoursRowsEnabled({ info: CRYPTO, interval: '1d', sessionId: 'regular' }), false);
});

// --- Alpaca's latest trade first, TradingView's price as the fallback ---------------------------------------------

test('extraSessionStart: when the pre-market or post-market that runs began, on the exchange clock', () => {
  // Friday 2026-11-20, 07:52 New York: the pre-market began at 04:00.
  assert.equal(extraSessionStart('pre_market', STOCK, ny(2026, 11, 20, 7, 52)), ny(2026, 11, 20, 4));
  assert.equal(extraSessionStart('post_market', STOCK, ny(2026, 11, 20, 17, 30)), ny(2026, 11, 20, 16));
  // Asked at an hour outside that session, it is the latest start before now: Friday's for a Saturday.
  assert.equal(extraSessionStart('pre_market', STOCK, ny(2026, 11, 21, 12)), ny(2026, 11, 20, 4));
  assert.equal(extraSessionStart('post_market', STOCK, ny(2026, 11, 20, 10)), ny(2026, 11, 19, 16));
  assert.equal(extraSessionStart('pre_market', STOCK, ny(2026, 11, 23, 3)), ny(2026, 11, 20, 4), 'Monday before four: Friday');
  // The public sessions alone give the same hours.
  assert.equal(extraSessionStart('pre_market', STOCK_OLD, ny(2026, 11, 20, 7, 52)), ny(2026, 11, 20, 4));
  assert.equal(extraSessionStart('post_market', STOCK_OLD, ny(2026, 11, 20, 17, 30)), ny(2026, 11, 20, 16));
  assert.equal(extraSessionStart('night', STOCK, ny(2026, 11, 20, 22)), null);
  assert.equal(extraSessionStart('pre_market', INDEX, ny(2026, 11, 20, 7)), null);
});

test('extraHoursWithTrade: a trade of Alpaca made in this session gives the price; the change is counted from the regular close', () => {
  const now = ny(2026, 11, 20, 8, 20);
  const fresh = { price: 655.1, time: ny(2026, 11, 20, 8, 15) };
  for (const info of [STOCK, STOCK_OLD]) {
    const ext = extraHoursWithTrade(extraHoursOf(PRE), PRE.lp, fresh, info, now);
    assert.equal(ext?.source, 'alpaca');
    assert.equal(ext?.session, 'pre_market');
    assert.equal(ext?.price, 655.1);
    assert.ok(Math.abs((ext?.change ?? 0) - (655.1 - 690.44)) < 1e-9);
    assert.ok(Math.abs((ext?.changePct ?? 0) - ((655.1 - 690.44) / 690.44) * 100) < 1e-9);
    assert.equal(ext?.time, Math.floor(fresh.time / 1000));
  }
  // TradingView has no trade of this session yet, Alpaca has: its price shows.
  const none = extraHoursOf({ ...PRE, rtc: null, rch: null, rchp: null, rtc_time: null });
  assert.equal(extraHoursWithTrade(none, PRE.lp, fresh, STOCK, now)?.price, 655.1);
  // After the bell (TradingView's own last trade of the fixture is of 17:00:00).
  const post = extraHoursWithTrade(extraHoursOf(POST), POST.lp, { price: 670.0, time: ny(2026, 11, 20, 16, 59) + 40_000 }, STOCK, ny(2026, 11, 20, 17, 1));
  assert.deepEqual([post?.source, post?.session, post?.price], ['alpaca', 'post_market', 670.0]);
  assert.equal(tradeInSession(fresh, 'pre_market', STOCK, now), true);
});

test('extraHoursWithTrade: a trade of Alpaca more than a minute older than the last one of TradingView is stale and not shown', () => {
  assert.equal(EXT_TRADE_MAX_LAG_MS, 60_000);
  // The pre-market of 20 November, TradingView's last trade at 07:41:55.
  const tv = extraHoursOf(PRE);
  const tvAt = PRE.rtc_time * 1000;
  const now = tvAt + 5_000;
  assert.equal(extraHoursWithTrade(tv, PRE.lp, { price: 655.1, time: tvAt + 2_000 }, STOCK, now)?.source, 'alpaca', 'newer than TradingView');
  assert.equal(extraHoursWithTrade(tv, PRE.lp, { price: 655.1, time: tvAt - 45_000 }, STOCK, now)?.source, 'alpaca', '45 s older: still current');
  assert.equal(extraHoursWithTrade(tv, PRE.lp, { price: 655.1, time: tvAt - 60_000 }, STOCK, now)?.source, 'alpaca', 'a minute to the second');
  assert.deepEqual(extraHoursWithTrade(tv, PRE.lp, { price: 655.1, time: tvAt - 61_000 }, STOCK, now), tv, '61 s older: stale');
  assert.deepEqual(extraHoursWithTrade(tv, PRE.lp, { price: 655.1, time: tvAt - 270_000 }, STOCK, now), tv, 'four and a half minutes older');
  // As measured on 20 November 2026, 09:03 New York (AAPL): TradingView 349.54 of 09:02:27, IEX 349.35 of 09:00:00.
  const aapl = extraHoursOf({ lp: 349.21, current_session: 'pre_market', rtc: 349.54, rtc_time: 1795183347, rch: 0.33, rchp: 0.09 });
  assert.deepEqual(extraHoursWithTrade(aapl, 349.21, { price: 349.35, time: 1795183200_000 }, STOCK, 1795183396_000), aapl);
  assert.equal(tradeInSession({ price: 349.35, time: 1795183200_000 }, 'pre_market', STOCK, 1795183396_000), true);
  // IEX stops at 17:00 New York, the post-market runs on to 20:00: at 19:30 its 16:59 trade is of this session, and stale.
  const late = extraHoursOf({ ...POST, rtc: 664.9, rtc_time: Math.floor(ny(2026, 11, 20, 19, 29) / 1000) });
  assert.deepEqual(extraHoursWithTrade(late, POST.lp, { price: 671.3, time: ny(2026, 11, 20, 16, 59) }, STOCK, ny(2026, 11, 20, 19, 30)), late);
  assert.equal(tradeInSession({ price: 671.3, time: ny(2026, 11, 20, 16, 59) }, 'post_market', STOCK, ny(2026, 11, 20, 19, 30)), true);
  // TradingView without a trade of the session, or without its time: nothing to be stale against.
  const quiet = extraHoursOf({ ...PRE, rtc: null, rch: null, rchp: null, rtc_time: null });
  assert.equal(extraHoursWithTrade(quiet, PRE.lp, { price: 655.1, time: ny(2026, 11, 20, 4, 5) }, STOCK, ny(2026, 11, 20, 9))?.source, 'alpaca');
  const untimed = extraHoursOf({ ...PRE, rtc_time: null });
  assert.equal(extraHoursWithTrade(untimed, PRE.lp, { price: 655.1, time: ny(2026, 11, 20, 4, 5) }, STOCK, ny(2026, 11, 20, 9))?.source, 'alpaca');
});

test('extraHoursWithTrade: an older latest trade, none, a trade of other hours or the night leave the price of TradingView', () => {
  const now = ny(2026, 11, 20, 7, 52);
  const tv = extraHoursOf(PRE);
  // IEX trades thinly out of hours: at 07:52 the latest trade was the evening before, 16:59.
  assert.deepEqual(extraHoursWithTrade(tv, PRE.lp, { price: 688.0, time: ny(2026, 11, 19, 16, 59) }, STOCK, now), tv);
  assert.equal(extraHoursWithTrade(tv, PRE.lp, { price: 688.0, time: ny(2026, 11, 19, 16, 59) }, STOCK, now)?.source, 'tradingview');
  assert.deepEqual(extraHoursWithTrade(tv, PRE.lp, null, STOCK, now), tv);
  assert.deepEqual(extraHoursWithTrade(tv, PRE.lp, { price: 0, time: ny(2026, 11, 20, 7, 50) }, STOCK, now), tv);
  // A symbol whose hours are not known has no session to place the trade in.
  assert.deepEqual(extraHoursWithTrade(tv, PRE.lp, { price: 655.1, time: ny(2026, 11, 20, 7, 50) }, null, now), tv);
  // A half day: the post-market runs from 13:00, the listed hours say 16:00. A regular trade of 12:59 is no post-market trade.
  const post = extraHoursOf(POST);
  assert.deepEqual(extraHoursWithTrade(post, POST.lp, { price: 668.2, time: ny(2026, 11, 27, 12, 59) }, STOCK, ny(2026, 11, 27, 14)), post);
  // Yesterday's post-market trade is not today's.
  assert.deepEqual(extraHoursWithTrade(post, POST.lp, { price: 668.2, time: ny(2026, 11, 19, 16, 59) }, STOCK, ny(2026, 11, 20, 16, 30)), post);
  const night = extraHoursOf(NIGHT);
  assert.deepEqual(extraHoursWithTrade(night, PRE.lp, { price: 1, time: ny(2026, 11, 20, 21) }, STOCK, ny(2026, 11, 20, 22)), night);
  assert.equal(extraHoursWithTrade(null, PRE.lp, { price: 655.1, time: ny(2026, 11, 20, 8) }, STOCK, ny(2026, 11, 20, 8, 5)), null, 'no session, no price');
});

// --- the watchlist column -----------------------------------------------------------------------------------------

test('compareExtraHours: the rows in an extended session first whatever the direction, then by value', () => {
  const rows = [
    { id: 'closed', ext: false, value: null },
    { id: 'up', ext: true, value: 1.2 },
    { id: 'none', ext: true, value: null },
    { id: 'down', ext: true, value: -5.18 },
  ];
  const sorted = (dir: 1 | -1) => [...rows].sort((a, b) => compareExtraHours(a, b, dir)).map((r) => r.id);
  assert.deepEqual(sorted(1), ['down', 'up', 'none', 'closed']);
  assert.deepEqual(sorted(-1), ['up', 'down', 'none', 'closed']);
});

// --- session backgrounds of extended-hours bars -------------------------------------------------------------------

test('prePostMarks: the bars before 09:30 and from 16:00 on an extended-hours chart, by the exchange clock', () => {
  const times = [ny(2026, 11, 20, 4), ny(2026, 11, 20, 9), ny(2026, 11, 20, 9, 30), ny(2026, 11, 20, 15, 30), ny(2026, 11, 20, 16), ny(2026, 11, 20, 19, 30)];
  for (const info of [STOCK, STOCK_OLD]) {
    const { pre, post } = prePostMarks(times, info);
    assert.deepEqual(pre.map((v) => (v === 1 ? 1 : 0)), [1, 1, 0, 0, 0, 0]);
    assert.deepEqual(post.map((v) => (v === 1 ? 1 : 0)), [0, 0, 0, 0, 1, 1]);
  }
  const hours = prePostHours(STOCK);
  assert.deepEqual([hours.pre[0].start, hours.pre[0].end, hours.post[0].start, hours.post[0].end], [240, 570, 960, 1200]);
  assert.equal(sessionKindAt(ny(2026, 11, 20, 8), hours, 'America/New_York'), 1);
  assert.equal(sessionKindAt(ny(2026, 11, 20, 12), hours, 'America/New_York'), 0);
  assert.equal(sessionKindAt(ny(2026, 11, 20, 18), hours, 'America/New_York'), 2);
  // Summer time: 08:00 New York is 12:00 UTC in July.
  assert.equal(sessionKindAt(Date.UTC(2026, 6, 15, 12), hours, 'America/New_York'), 1);
  assert.equal(sessionKindAt(Date.UTC(2026, 6, 15, 13, 30), hours, 'America/New_York'), 0);
  // A symbol without those hours shades nothing.
  assert.ok(prePostMarks(times, INDEX).pre.every((v) => Number.isNaN(v)));
});

test('prePostBackgroundsOn: intraday bars of the extended session only', () => {
  assert.equal(prePostBackgroundsOn(hourExtended), true);
  assert.equal(prePostBackgroundsOn(hourRegular), false);
  assert.equal(prePostBackgroundsOn({ ...daily, sessionId: 'extended' }), false);
  assert.equal(prePostBackgroundsOn({ info: INDEX, interval: '1h', sessionId: 'extended' }), false);
});

// --- "Last update at ..." -----------------------------------------------------------------------------------------

test("formatAdaptiveTime: the time alone today, with the day in this year, with the year before it; TradingView's Intl options", () => {
  const zone = 'America/New_York';
  const now = ny(2026, 11, 20, 7, 52);
  assert.equal(formatAdaptiveTime(PRE.rtc_time * 1000, now, zone), '07:41 GMT-5');
  assert.equal(formatAdaptiveTime(PRE.lp_time * 1000, now, zone), 'Nov 19, 19:59 GMT-5');
  assert.equal(formatAdaptiveTime(ny(2025, 11, 19, 15, 59), now, zone), 'Nov 19, 2025, 15:59 GMT-5');
  // The same day number a month earlier is not today.
  assert.equal(formatAdaptiveTime(ny(2026, 10, 20, 9, 0) - 3_600_000, now, zone), 'Oct 20, 09:00 GMT-4');
});
