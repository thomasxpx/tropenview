import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { alertSourceOf } from '../../../src/shared/alerts.ts';
import {
  appBarTime,
  backoffMs,
  dataMode,
  decodeFrames,
  delaySeconds,
  encodeFrame,
  encodeMessage,
  isHeartbeat,
  isTvSymbolId,
  mergeBars,
  parseTvSession,
  tvResolution,
  type TvBar,
} from '../../../src/shared/tvfeed.ts';
import { Fallback, fredBars, yahooBars } from '../fallback.ts';
import { Feeds } from '../feeds.ts';
import { Fred, parseFredCsv, recessionPeriods } from '../fred.ts';
import { Markets } from '../markets.ts';
import { TvError, type TvSocket } from '../tvfeedModel.ts';
import { TvFeed } from '../tvfeed.ts';
import { searchRowOf, TvSearch } from '../tvsearch.ts';

// ---------------------------------------------------------------------------
// A stand-in for TradingView's socket: records what the service sends, lets the test answer.
// ---------------------------------------------------------------------------

class FakeSocket implements TvSocket {
  sent: Array<{ m: string; p: any[] }> = [];
  raw: string[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;

  send(data: string): void {
    this.raw.push(data);
    for (const payload of decodeFrames(data)) {
      if (isHeartbeat(payload)) continue;
      this.sent.push(JSON.parse(payload));
    }
  }

  close(): void {
    this.closed = true;
  }

  /** The server says something. */
  say(m: string, p: unknown[]): void {
    this.onmessage?.({ data: encodeMessage(m, p) });
  }

  hello(): void {
    this.onmessage?.({ data: encodeFrame(JSON.stringify({ session_id: '0.1.2_fra2-charts-free-4-test', timestamp: 1, release: 'release_test' })) });
  }

  drop(code = 1006): void {
    this.onclose?.({ code });
  }

  of(method: string): any[][] {
    return this.sent.filter((x) => x.m === method).map((x) => x.p);
  }
}

function harness(extra: Partial<ConstructorParameters<typeof TvFeed>[0]> = {}) {
  const sockets: FakeSocket[] = [];
  const lines: string[] = [];
  const clock = { now: 1_800_000_000_000 };
  const feed = new TvFeed({
    cacheDir: null,
    log: (line) => lines.push(line),
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => clock.now,
    random: () => 0,
    ...extra,
  });
  return { feed, sockets, lines, clock };
}

const pts = (bars: number[][]) => bars.map((v, i) => ({ i, v }));
/** Hourly bars ending at `end` (seconds), newest last. */
const hourly = (end: number, n: number, base = 100): number[][] => Array.from({ length: n }, (_, i) => [end - (n - 1 - i) * 3600, base + i, base + i + 1, base + i - 1, base + i + 0.5, 10]);

/** Answers the series the socket was asked for last: resolves the symbol, sends the bars, completes. */
function answer(socket: FakeSocket, bars: number[][], done: Record<string, unknown> = {}, resolved: Record<string, unknown> = {}): string {
  const create = socket.of('create_series').at(-1) as any[];
  const cs = create[0];
  socket.say('symbol_resolved', [cs, 'sds_sym_1', { name: 'US10Y', description: 'United States 10 Year Government Bonds Yield', exchange: 'TVC', pricescale: 1000, timezone: 'America/New_York', type: 'bond', session: '1900-1730', ...resolved }]);
  socket.say('timescale_update', [cs, { sds_1: { s: pts(bars), lbs: { bar_close_time: (bars.at(-1)?.[0] ?? 0) + 3600 } } }]);
  socket.say('series_completed', [cs, 'sds_1', 'streaming', 's1', { rt_update_period: 1, ...done }]);
  return cs;
}

// ---------------------------------------------------------------------------
// The shared, pure parts
// ---------------------------------------------------------------------------

test('frames: length-prefixed, several per message, heartbeats told apart', () => {
  assert.equal(encodeFrame('abc'), '~m~3~m~abc');
  const data = encodeMessage('du', ['cs', { a: '~m~2~m~' }]) + encodeFrame('~h~7') + encodeFrame('{"x":1}');
  const frames = decodeFrames(data);
  assert.equal(frames.length, 3);
  assert.deepEqual(JSON.parse(frames[0]), { m: 'du', p: ['cs', { a: '~m~2~m~' }] });
  assert.ok(isHeartbeat(frames[1]));
  assert.ok(!isHeartbeat(frames[2]));
  // A frame that claims more than there is ends the reading.
  assert.deepEqual(decodeFrames('~m~3~m~abc~m~99~m~x'), ['abc']);
  assert.deepEqual(decodeFrames('garbage'), []);
});

test("symbol ids: TradingView's are EXCHANGE:NAME on an exchange OpenView does not read itself", () => {
  for (const id of ['TVC:US10Y', 'CBOE:VIX', 'SP:SPX', 'NASDAQ:AAPL', 'AMEX:SPY', 'ECONOMICS:USINTR', 'CME_MINI:ES1!', 'FX_IDC:EURUSD', 'NYSE:BRK.B', 'CRYPTOCAP:BTC.D']) assert.ok(isTvSymbolId(id), id);
  for (const id of ['BTCUSDT', 'HL:BTC', 'HL:xyz:AAPL', 'HL:spot:@107', 'BYBIT:BTCUSDT.P', 'OKX:BTC-USDT-SWAP', 'DEX:solana:abc', 'ALPACA:AAPL', 'BINANCE:BTCUSDT', '=TVC:US10Y-TVC:US02Y', 'tvc:us10y', ''])
    assert.ok(!isTvSymbolId(id), id);
  assert.equal(alertSourceOf('TVC:US10Y'), 'tv');
  assert.equal(alertSourceOf('BYBIT:BTCUSDT'), 'bybit');
  assert.equal(alertSourceOf('BTCUSDT'), 'binance');
});

test('intervals as the feed names them', () => {
  assert.equal(tvResolution('1m'), '1');
  assert.equal(tvResolution('45m'), '45');
  assert.equal(tvResolution('1h'), '60');
  assert.equal(tvResolution('4h'), '240');
  assert.equal(tvResolution('1d'), '1D');
  assert.equal(tvResolution('1w'), '1W');
  assert.equal(tvResolution('1M'), '1M');
  assert.equal(tvResolution('bogus'), null);
});

test('bars merge: the forming bar is replaced, new ones appended, a page of older ones prepended', () => {
  const b = (t: number, c: number): TvBar => [t, c, c, c, c, 0];
  let bars: TvBar[] = [b(10, 1), b(20, 2)];
  bars = mergeBars(bars, [b(20, 2.5), b(30, 3)]);
  assert.deepEqual(bars.map((x) => [x[0], x[4]]), [[10, 1], [20, 2.5], [30, 3]]);
  bars = mergeBars(bars, [b(1, 0.1), b(5, 0.5)]);
  assert.deepEqual(bars.map((x) => x[0]), [1, 5, 10, 20, 30]);
  bars = mergeBars(bars, [b(5, 0.55), b(7, 0.7), b(10, 1.1)]);
  assert.deepEqual(bars.map((x) => [x[0], x[4]]), [[1, 0.1], [5, 0.55], [7, 0.7], [10, 1.1], [20, 2.5], [30, 3]]);
  assert.deepEqual(mergeBars([], [b(1, 1)]).length, 1);
});

test('a daily bar sits on its trading day: the open of the evening before counts for the next day', () => {
  const ny = 'America/New_York';
  // Apple's daily bar of Tuesday 2026-11-17 opens at 09:30 New York = 14:30 UTC.
  assert.equal(appBarTime(Date.UTC(2026, 10, 17, 14, 30) / 1000, '1D', ny), Date.UTC(2026, 10, 17));
  // The 10 year yield's Tuesday session opens on Monday 19:00 New York = Tuesday 00:00 UTC; and on Sunday for Monday.
  assert.equal(appBarTime(Date.UTC(2026, 10, 17, 0, 0) / 1000, '1D', ny), Date.UTC(2026, 10, 17));
  assert.equal(appBarTime(Date.UTC(2026, 10, 16, 0, 0) / 1000, '1D', ny), Date.UTC(2026, 10, 16));
  // In summer the same open is 23:00 UTC of the day before.
  assert.equal(appBarTime(Date.UTC(2026, 6, 13, 23, 0) / 1000, '1D', ny), Date.UTC(2026, 6, 14));
  // An economic series is stamped at midnight UTC.
  assert.equal(appBarTime(Date.UTC(2026, 9, 29) / 1000, '1D', 'Etc/UTC'), Date.UTC(2026, 9, 29));
  // A week sits on its Monday, a month on its 1st; intraday bars keep their time.
  assert.equal(appBarTime(Date.UTC(2026, 10, 16, 0, 0) / 1000, '1W', ny), Date.UTC(2026, 10, 16));
  assert.equal(appBarTime(Date.UTC(2026, 10, 18, 14, 30) / 1000, '1W', ny), Date.UTC(2026, 10, 16));
  assert.equal(appBarTime(Date.UTC(2026, 10, 2, 14, 30) / 1000, '1M', ny), Date.UTC(2026, 10, 1));
  assert.equal(appBarTime(1_794_996_000, '60', ny), 1_794_996_000_000);
});

test('delay and data mode from update_mode', () => {
  assert.equal(delaySeconds('delayed_streaming_900'), 900);
  assert.equal(delaySeconds('streaming'), 0);
  assert.equal(delaySeconds('streaming', 600), 600);
  assert.equal(dataMode('delayed_streaming_900'), 'delayed_streaming');
  assert.equal(dataMode('endofday'), 'endofday');
  assert.equal(dataMode('streaming'), 'streaming');
});

test('session strings', () => {
  assert.deepEqual(parseTvSession('24x7'), [{ start: 0, end: 1440, days: [1, 2, 3, 4, 5, 6, 7] }]);
  assert.deepEqual(parseTvSession('0930-1600'), [{ start: 570, end: 960, days: [2, 3, 4, 5, 6] }]);
  assert.deepEqual(parseTvSession('1900-1730'), [{ start: 1140, end: 1050, days: [2, 3, 4, 5, 6] }]);
  assert.deepEqual(parseTvSession('0400-0930,0930-1600:23456|1000-1400:7').map((p) => [p.start, p.end, p.days.join('')]), [
    [240, 570, '23456'],
    [570, 960, '23456'],
    [600, 840, '7'],
  ]);
});

test('reconnects wait 5 s doubling to 5 minutes, with up to 30 % on top; a refusal starts at a minute', () => {
  assert.equal(backoffMs(0, 0), 5000);
  assert.equal(backoffMs(1, 0), 10_000);
  assert.equal(backoffMs(3, 0), 40_000);
  assert.equal(backoffMs(6, 0), 300_000);
  assert.equal(backoffMs(40, 0), 300_000);
  assert.equal(backoffMs(0, 1), 6500);
  assert.equal(backoffMs(0, 0, true), 60_000);
  assert.equal(backoffMs(5, 1, true), 390_000);
});

// ---------------------------------------------------------------------------
// The feed
// ---------------------------------------------------------------------------

test('one socket for every series and quote; the series loads and follows the market', async () => {
  const { feed, sockets, lines } = harness();
  const end = 1_799_996_400;
  const p1 = feed.ensure('TVC:US10Y', '60', 'regular', 300);
  assert.equal(sockets.length, 1, 'the first need opens the socket');
  const socket = sockets[0];
  assert.equal(socket.sent.length, 0, 'nothing is sent before the greeting');
  socket.hello();
  assert.deepEqual(socket.sent[0], { m: 'set_auth_token', p: ['unauthorized_user_token'] });
  const create = socket.of('create_series')[0];
  assert.deepEqual(create.slice(1), ['sds_1', 's1', 'sds_sym_1', '60', 300, '']);
  assert.deepEqual(JSON.parse(String(socket.of('resolve_symbol')[0][2]).slice(1)), { symbol: 'TVC:US10Y', adjustment: 'splits', session: 'regular' });
  const cs = answer(socket, hourly(end, 300));
  const s1 = await p1;
  assert.equal(s1.bars.length, 300);
  assert.equal(s1.live, true);
  assert.equal(s1.info?.description, 'United States 10 Year Government Bonds Yield');
  assert.equal(s1.info?.pricescale, 1000);
  assert.equal(s1.closeTime, end + 3600);

  // A second symbol, a second page, quotes: the same socket.
  const p2 = feed.ensure('NASDAQ:AAPL', '1D', 'regular', 500);
  feed.setQuotes('page:a', ['TVC:US10Y', 'NASDAQ:AAPL']);
  feed.setQuotes('alerts', ['TVC:US10Y']);
  assert.equal(sockets.length, 1);
  assert.equal(socket.of('create_series').length, 2);
  assert.deepEqual(socket.of('quote_add_symbols').map((p) => p.slice(1)), [['TVC:US10Y', 'NASDAQ:AAPL']], 'a symbol two owners need is asked for once');
  answer(socket, hourly(end, 500));
  assert.equal((await p2).bars.length, 500);

  // The same series asked for again costs nothing.
  const sentBefore = socket.sent.length;
  assert.equal((await feed.ensure('TVC:US10Y', '60', 'regular', 1000)).bars.length, 300);
  assert.equal(socket.sent.length, sentBefore);

  // Live: the forming bar's update, then a new bar.
  const seen: number[][] = [];
  feed.onBars((series, bars) => series.symbol === 'TVC:US10Y' && seen.push(...bars));
  socket.say('du', [cs, { sds_1: { s: [{ i: 299, v: [end, 399, 401, 398, 400.25, 12] }], lbs: { bar_close_time: end + 3600 } } }]);
  socket.say('du', [cs, { sds_1: { s: [{ i: 300, v: [end + 3600, 400.25, 400.5, 400, 400.4, 1] }], lbs: { bar_close_time: end + 7200 } } }]);
  assert.deepEqual(seen.map((b) => [b[0], b[4]]), [[end, 400.25], [end + 3600, 400.4]]);
  assert.equal(s1.bars.length, 301);
  assert.equal(s1.bars[299][4], 400.25);

  // Heartbeats are echoed as they came.
  socket.onmessage?.({ data: encodeFrame('~h~42') });
  assert.equal(socket.raw.at(-1), '~m~5~m~~h~42');

  assert.equal(lines.filter((l) => /^tv: connecting/.test(l)).length, 1);
  assert.equal(lines.filter((l) => /^tv: series open/.test(l)).length, 2);
  assert.equal(feed.status().connects, 1);
  feed.close();
  assert.ok(socket.closed);
});

test('older bars are paged with request_more_data; "limit" and "end" say there is nothing older', async () => {
  const { feed, sockets } = harness();
  const end = 1_799_996_400;
  const p = feed.ensure('TVC:US10Y', '60', 'regular', 300);
  sockets[0].hello();
  const cs = answer(sockets[0], hourly(end, 300));
  const series = await p;
  const more = feed.more(series, 1000);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(sockets[0].of('request_more_data'), [[cs, 'sds_1', 1000]]);
  sockets[0].say('timescale_update', [cs, { sds_1: { s: pts(hourly(end - 300 * 3600, 1000, 10)) } }]);
  sockets[0].say('series_completed', [cs, 'sds_1', 'streaming', 's1', { rt_update_period: 1, data_completed: 'limit' }]);
  await more;
  assert.equal(series.bars.length, 1300);
  assert.equal(series.complete, 'limit');
  assert.ok(series.bars.every((b, i) => i === 0 || b[0] > series.bars[i - 1][0]), 'sorted, no bar twice');
  // Nothing older: no further request.
  await feed.more(series, 1000);
  assert.equal(sockets[0].of('request_more_data').length, 1);
  feed.close();
});

test('an unknown symbol is refused once and not asked again within the minute', async () => {
  const { feed, sockets, clock } = harness();
  const p = feed.ensure('TVC:NOPE', '60', 'regular', 300);
  sockets[0].hello();
  const cs = sockets[0].of('create_series')[0][0];
  sockets[0].say('symbol_error', [cs, 'sds_sym_1', 'invalid symbol']);
  await assert.rejects(p, (err: unknown) => err instanceof TvError && err.code === 'invalid_symbol' && err.status === 404);
  assert.equal(sockets[0].of('chart_delete_session').length, 1, 'its chart session is closed');
  await assert.rejects(feed.ensure('TVC:NOPE', '60', 'regular', 300));
  assert.equal(sockets[0].of('create_series').length, 1);
  clock.now += 61_000;
  void feed.ensure('TVC:NOPE', '60', 'regular', 300).catch(() => {});
  assert.equal(sockets[0].of('create_series').length, 2);
  feed.close();
});

test('at most maxSeries open: the least recently used series nobody shows is closed first', async () => {
  const { feed, sockets, clock, lines } = harness({ maxSeries: 2 });
  const end = 1_799_996_400;
  const a = feed.ensure('TVC:US10Y', '60', 'regular', 300);
  sockets[0].hello();
  const csA = answer(sockets[0], hourly(end, 300));
  await a;
  clock.now += 1000;
  const b = feed.ensure('TVC:US02Y', '60', 'regular', 300);
  const csB = answer(sockets[0], hourly(end, 300));
  await b;
  // A page shows the older one: the newer, unwatched one has to go.
  feed.retain('page:x', [{ symbol: 'TVC:US10Y', resolution: '60', session: 'regular' }]);
  clock.now += 1000;
  const c = feed.ensure('TVC:VIX', '60', 'regular', 300);
  assert.deepEqual(sockets[0].of('remove_series'), [[csB, 'sds_1']]);
  assert.deepEqual(sockets[0].of('chart_delete_session'), [[csB]]);
  answer(sockets[0], hourly(end, 300));
  await c;
  assert.equal(feed.status().openSeries, 2);
  assert.ok(feed.status().series.some((s) => s.symbol === 'TVC:US10Y'));
  assert.ok(lines.some((l) => /series close TVC:US02Y 60 \(least recently used\)/.test(l)));
  assert.equal(sockets.length, 1);
  void csA;
  feed.close();
});

test('new series go through one limit a minute for the whole box: a burst, the rest in turn, a reconnect included', async () => {
  // 6000 a minute is a token every 10 ms: the test can wait for the turns. Two at once.
  const { feed, sockets, clock, lines } = harness({ openPerMinute: 6000, openBurst: 2 });
  const end = 1_799_996_400;
  const symbols = ['TVC:US10Y', 'TVC:US02Y', 'TVC:VIX', 'TVC:DXY', 'TVC:GOLD'];
  const list = symbols.map((symbol) => ({ symbol, resolution: '60', session: 'regular' as const }));
  feed.retain('page:a', list.slice(0, 4), 'acct-a');
  feed.retain('page:b', list.slice(4), 'acct-b');
  const socket = sockets[0];
  socket.hello();
  assert.equal(socket.of('create_series').length, 2, 'two are opened at once, the others wait');
  assert.equal(feed.status().opening.waiting, 3);
  assert.ok(lines.some((l) => /waits its turn/.test(l)));
  const opened = () => socket.of('resolve_symbol').map((p) => JSON.parse(String(p[2]).slice(1)).symbol as string);
  const turn = async () => {
    const before = socket.of('create_series').length;
    clock.now += 10;
    for (let i = 0; i < 200 && socket.of('create_series').length === before; i++) await new Promise((r) => setTimeout(r, 5));
  };
  await turn();
  // The third to open is the other account's one series: it did not wait behind all of the first account's.
  assert.deepEqual(opened().slice(0, 3), ['TVC:US10Y', 'TVC:US02Y', 'TVC:GOLD']);
  await turn();
  await turn();
  assert.deepEqual(opened().sort(), [...symbols].sort());
  assert.equal(feed.status().opening.waiting, 0);
  assert.equal(feed.status().opening.queued, 3);

  // A series that is asked for again while it waits is not queued twice.
  const more = { symbol: 'TVC:SILVER', resolution: '60', session: 'regular' as const };
  feed.retain('page:a', [...list.slice(0, 4), more], 'acct-a');
  feed.retain('page:a', [...list.slice(0, 4), more], 'acct-a');
  assert.equal(feed.status().opening.waiting, 1);
  // The page lets go of it before its turn: when the turn comes nothing is asked of TradingView.
  feed.retain('page:a', list.slice(0, 4), 'acct-a');
  clock.now += 11 * 60_000;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(socket.of('create_series').length, 5);
  void end;
  feed.close();
});

test('an account has so many series open at once: one none of its pages shows makes room, else it is refused; another account goes on', async () => {
  const { feed, sockets, clock, lines } = harness({ maxPerAccount: 2 });
  const end = 1_799_996_400;
  const of = (symbol: string) => ({ symbol, resolution: '60', session: 'regular' as const });
  const a = feed.ensure('TVC:US10Y', '60', 'regular', 300, 'acct-a');
  sockets[0].hello();
  const csA = answer(sockets[0], hourly(end, 300));
  await a;
  clock.now += 1000;
  const b = feed.ensure('TVC:US02Y', '60', 'regular', 300, 'acct-a');
  answer(sockets[0], hourly(end, 300));
  await b;
  assert.equal(feed.accountOpen('acct-a'), 2);
  // A third: the one used longest ago, which no page of the account shows, is let go for it.
  clock.now += 1000;
  const c = feed.ensure('TVC:VIX', '60', 'regular', 300, 'acct-a');
  assert.deepEqual(sockets[0].of('remove_series'), [[csA, 'sds_1']]);
  assert.ok(lines.some((l) => /series close TVC:US10Y 60 \(its account is at its cap\)/.test(l)));
  answer(sockets[0], hourly(end, 300));
  await c;
  assert.equal(feed.accountOpen('acct-a'), 2);

  // Its pages show both: a third is refused, and so is a page's list beyond the cap.
  assert.equal(feed.retain('page:a1', [of('TVC:US02Y'), of('TVC:VIX')], 'acct-a'), 0);
  await assert.rejects(feed.ensure('TVC:DXY', '60', 'regular', 300, 'acct-a'), (err: unknown) => err instanceof TvError && err.code === 'limit' && err.status === 429);
  assert.equal(feed.retain('page:a2', [of('TVC:US02Y'), of('TVC:DXY'), of('TVC:GOLD')], 'acct-a'), 2, 'the one it has already is kept, the two new ones are left out');
  assert.equal(sockets[0].of('create_series').length, 3, 'nothing more was asked of TradingView');
  // What the account has open already it may read again.
  assert.equal((await feed.ensure('TVC:VIX', '60', 'regular', 300, 'acct-a')).symbol, 'TVC:VIX');

  // Another account is not held back by it, and one of its series that the first account also reads costs TradingView nothing.
  const d = feed.ensure('TVC:DXY', '60', 'regular', 300, 'acct-b');
  answer(sockets[0], hourly(end, 300));
  await d;
  assert.equal(feed.accountOpen('acct-b'), 1);
  assert.equal((await feed.ensure('TVC:VIX', '60', 'regular', 300, 'acct-b')).symbol, 'TVC:VIX');
  assert.equal(sockets[0].of('create_series').length, 4);
  assert.equal(feed.accountOpen('acct-b'), 2);
  // The page closes: its series are no longer held, and the next one asked for takes the place of the oldest.
  feed.retain('page:a1', [], 'acct-a');
  feed.retain('page:a2', [], 'acct-a');
  clock.now += 1000;
  const e = feed.ensure('TVC:GOLD', '60', 'regular', 300, 'acct-a');
  answer(sockets[0], hourly(end, 300));
  await e;
  assert.equal(feed.accountOpen('acct-a'), 2);
  // The box's own needs (the alerts' quotes, the tests) have no account and no cap.
  for (const symbol of ['TVC:A1', 'TVC:A2', 'TVC:A3']) {
    const p = feed.ensure(symbol, '60', 'regular', 300);
    answer(sockets[0], hourly(end, 300));
    await p;
  }
  feed.close();
});

test('symbol search: each account has its share of the minute', async () => {
  const urls: string[] = [];
  const clock = { now: 1_800_000_000_000 };
  const search = new TvSearch({
    log: () => {},
    now: () => clock.now,
    perAccountPerMinute: 3,
    fetchImpl: (async (url: string) => (urls.push(String(url)), Response.json({ symbols: [{ symbol: 'X', description: 'x', type: 'index', exchange: 'TVC' }] }))) as unknown as typeof fetch,
  });
  for (let i = 0; i < 3; i++) {
    clock.now += 500;
    await search.search(`A${i}`, '', '', 'acct-a');
  }
  await assert.rejects(search.search('A3', '', '', 'acct-a'), /Too many searches/);
  assert.equal(urls.length, 3);
  // What is remembered costs nothing and is not counted; another account searches on.
  assert.equal((await search.search('A0', '', '', 'acct-a')).length, 1);
  assert.equal((await search.search('B0', '', '', 'acct-b')).length, 1);
  assert.equal(urls.length, 4);
  clock.now += 61_000;
  assert.equal((await search.search('A3', '', '', 'acct-a')).length, 1);
});

test('a dropped socket is not reopened at once: 5 s first, and only while something is needed', async () => {
  const { feed, sockets, clock, lines } = harness();
  const end = 1_799_996_400;
  const p = feed.ensure('TVC:US10Y', '60', 'regular', 300);
  sockets[0].hello();
  answer(sockets[0], hourly(end, 300));
  const series = await p;
  feed.retain('page:x', [{ symbol: 'TVC:US10Y', resolution: '60', session: 'regular' }]);
  sockets[0].drop();
  assert.equal(sockets.length, 1, 'no reconnect in the same breath');
  assert.equal(series.live, false);
  const status = feed.status();
  assert.equal(status.state, 'waiting');
  assert.equal((status.nextAttemptAt as number) - clock.now, 5000);
  assert.ok(lines.some((l) => /next attempt in 5 s/.test(l)));
  // Meanwhile the page is answered at once with what there is.
  assert.equal((await feed.ensure('TVC:US10Y', '60', 'regular', 300)).bars.length, 300);
  await assert.rejects(feed.ensure('TVC:VIX', '60', 'regular', 300), (err: unknown) => err instanceof TvError && err.code === 'unavailable');
  assert.equal(sockets.length, 1);
  feed.close();

  // Nothing needed: a close is the end of it.
  const idle = harness({ lingerMs: 0 });
  idle.feed.setQuotes('page:y', ['TVC:VIX']);
  idle.sockets[0].hello();
  idle.feed.setQuotes('page:y', []);
  idle.sockets[0].drop();
  assert.equal(idle.feed.status().state, 'idle');
  assert.equal(idle.sockets.length, 1);
  idle.feed.close();
});

test('bars are kept on disk: a later start asks only for what is missing, and drops a cache whose history changed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ov-tv-'));
  try {
    const end = 1_799_996_400;
    const first = harness({ cacheDir: dir });
    first.clock.now = (end + 600) * 1000;
    const p = first.feed.ensure('TVC:US10Y', '60', 'regular', 300);
    first.sockets[0].hello();
    answer(first.sockets[0], hourly(end, 300));
    await p;
    first.feed.close();
    assert.equal(readdirSync(dir).filter((f) => f.endsWith('.json')).length, 1);

    // Five hours later, a new process.
    const second = harness({ cacheDir: dir });
    second.clock.now = (end + 5 * 3600 + 600) * 1000;
    const q = second.feed.ensure('TVC:US10Y', '60', 'regular', 300);
    second.sockets[0].hello();
    const count = second.sockets[0].of('create_series')[0][5];
    assert.ok(count >= 6 && count <= 20, `only the gap is asked for (${count})`);
    // The first of them are the bars the disk has already (bar 293 of the first run onwards), unchanged.
    const tail = hourly(end + 5 * 3600, 12).map((b, i) => [b[0], 393 + i, 393 + i + 1, 393 + i - 1, 393 + i + 0.5, 10]);
    answer(second.sockets[0], tail);
    const series = await q;
    assert.equal(series.bars.length, 305);
    assert.equal(series.info?.name, 'US10Y');
    second.feed.close();

    // A closed bar reads differently (a split): the cache goes, the rest is asked for again.
    const third = harness({ cacheDir: dir });
    third.clock.now = (end + 6 * 3600 + 600) * 1000;
    const r = third.feed.ensure('TVC:US10Y', '60', 'regular', 300);
    third.sockets[0].hello();
    const halved = hourly(end + 6 * 3600, 12).map((b) => [b[0], 50, 51, 49, 50.5, 10]);
    const create = third.sockets[0].of('create_series')[0];
    third.sockets[0].say('timescale_update', [create[0], { sds_1: { s: pts(halved) } }]);
    third.sockets[0].say('series_completed', [create[0], 'sds_1', 'streaming', 's1', {}]);
    assert.equal(third.sockets[0].of('request_more_data').length, 1, 'the rest of a fresh series is asked for');
    assert.equal(third.sockets[0].of('request_more_data')[0][2], 300 - 12);
    third.sockets[0].say('timescale_update', [create[0], { sds_1: { s: pts(hourly(end - 6 * 3600, 288, 20)) } }]);
    third.sockets[0].say('series_completed', [create[0], 'sds_1', 'streaming', 's1', {}]);
    const fresh = await r;
    assert.equal(fresh.bars.length, 300);
    assert.ok(third.lines.some((l) => /a closed bar changed/.test(l)));
    third.feed.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('alerts on TradingView symbols and on spreads of them ride on the shared quote session', () => {
  const { feed, sockets } = harness();
  const ticks: Array<[string, number]> = [];
  const feeds = new Feeds({ onTick: (symbol, price) => ticks.push([symbol, price]), log: () => {}, tv: feed });
  feeds.setSymbols(['TVC:US10Y', '=TVC:US10Y-TVC:US02Y']);
  assert.equal(sockets.length, 1);
  sockets[0].hello();
  const qs = sockets[0].of('quote_create_session')[0][0];
  assert.deepEqual(sockets[0].of('quote_add_symbols'), [[qs, 'TVC:US10Y', 'TVC:US02Y']]);
  assert.equal(sockets[0].of('create_series').length, 0, 'no chart series for an alert');
  assert.equal(feeds.live('TVC:US10Y'), false);
  sockets[0].say('qsd', [qs, { n: 'TVC:US10Y', s: 'ok', v: { lp: 4.5, description: 'United States 10 Year Government Bonds Yield' } }]);
  assert.equal(feeds.live('TVC:US10Y'), true);
  assert.equal(feeds.live('=TVC:US10Y-TVC:US02Y'), false, 'a spread waits for all of its legs');
  sockets[0].say('qsd', [qs, { n: 'TVC:US02Y', s: 'ok', v: { lp: 4.0 } }]);
  sockets[0].say('qsd', [qs, { n: 'TVC:US10Y', s: 'ok', v: { lp: 4.6 } }]);
  // An update without a price (the day's volume) is no tick.
  sockets[0].say('qsd', [qs, { n: 'TVC:US10Y', s: 'ok', v: { volume: 12 } }]);
  assert.deepEqual(
    ticks.map(([s, p]) => [s, Math.round(p * 1000) / 1000]),
    [['TVC:US10Y', 4.5], ['=TVC:US10Y-TVC:US02Y', 0.5], ['TVC:US10Y', 4.6], ['=TVC:US10Y-TVC:US02Y', 0.6]]
  );
  assert.equal(feeds.last('=TVC:US10Y-TVC:US02Y')?.price.toFixed(3), '0.600');
  assert.equal(feeds.unavailable('TVC:US10Y'), null);
  assert.equal(feeds.status().find((f) => f.name === 'TradingView')?.symbols, 2);
  feed.close();

  // A service whose feed is off says so instead of watching nothing in silence.
  const off = new TvFeed({ url: 'off', cacheDir: null, log: () => {} });
  const without = new Feeds({ onTick: () => {}, log: () => {}, tv: off });
  assert.match(String(without.unavailable('TVC:US10Y')), /switched off/);
  assert.match(String(without.unavailable('=TVC:US10Y-TVC:US02Y')), /switched off/);
  off.close();
});

// ---------------------------------------------------------------------------
// The pages' side: watch sets, bars, the fallback
// ---------------------------------------------------------------------------

function marketsHarness(feedOptions: Partial<ConstructorParameters<typeof TvFeed>[0]> = {}) {
  const h = harness(feedOptions);
  const events: Array<{ client: string; event: string; data: any }> = [];
  const streams = new Set<string>(['c1', 'c2']);
  const fetched: string[] = [];
  const fetchImpl = (async (url: string) => {
    fetched.push(String(url));
    if (String(url).includes('fred.stlouisfed.org')) return new Response('observation_date,DGS10\n2026-11-13,4.10\n2026-11-16,4.20\n2026-11-17,.\n2026-11-18,4.30\n');
    return Response.json({ chart: { result: [{ timestamp: [1_799_990_000, 1_799_990_300, 1_799_990_600], indicators: { quote: [{ open: [4.1, 4.2, null], high: [4.3, 4.4, null], low: [4.0, 4.1, null], close: [4.2, 4.3, null], volume: [0, 0, null] }] } }] } });
  }) as unknown as typeof fetch;
  const fred = new Fred({ cacheDir: null, log: () => {}, fetchImpl, now: () => h.clock.now });
  const fallback = new Fallback({ fred, log: () => {}, fetchImpl, now: () => h.clock.now });
  const markets = new Markets({
    feed: h.feed,
    search: new TvSearch({ log: () => {}, fetchImpl }),
    fred,
    fallback,
    log: (line) => h.lines.push(line),
    sendTo: (client, event, data) => {
      if (!streams.has(client)) return false;
      events.push({ client, event, data });
      return true;
    },
  });
  return { ...h, markets, events, streams, fetched };
}

test('a page watches through its stream: bars and quotes reach the pages that show them, and only those', async () => {
  const { feed, sockets, markets, events } = marketsHarness();
  const end = 1_799_996_400;
  assert.equal((await markets.handle('POST', '/api/tv/watch', new URLSearchParams(), { client: 'gone', series: [] }))?.status, 409);
  const watch = await markets.handle('POST', '/api/tv/watch', new URLSearchParams(), {
    client: 'c1',
    series: [{ symbol: 'TVC:US10Y', interval: '1h' }, { symbol: 'HL:BTC', interval: '1h' }, { symbol: 'TVC:US10Y', interval: '7m' }],
    quotes: ['TVC:US10Y', 'BTCUSDT'],
  });
  assert.deepEqual(watch?.body, { ok: true, series: 1, dropped: 0, quotes: 1, connected: false });
  sockets[0].hello();
  const cs = answer(sockets[0], hourly(end, 300));
  const qs = sockets[0].of('quote_create_session')[0][0];
  sockets[0].say('qsd', [qs, { n: 'TVC:US10Y', s: 'ok', v: { lp: 4.5, chp: -0.3, current_session: 'market', update_mode: 'streaming', volume: 1e100, session_holidays: 'x' } }]);
  sockets[0].say('du', [cs, { sds_1: { s: [{ i: 299, v: [end, 1, 2, 0.5, 1.5, 3] }], lbs: { bar_close_time: end + 3600 } } }]);
  const bars = events.filter((e) => e.event === 'tvbar');
  assert.deepEqual(bars.at(-1), { client: 'c1', event: 'tvbar', data: { k: 'TVC:US10Y|1h|regular', b: [end * 1000, 1, 2, 0.5, 1.5, 3], ct: (end + 3600) * 1000 } });
  assert.ok(bars.every((e) => e.client === 'c1'));
  const quote = events.find((e) => e.event === 'tvquote');
  assert.deepEqual(quote?.data, { s: 'TVC:US10Y', q: { lp: 4.5, chp: -0.3, current_session: 'market', update_mode: 'streaming' }, ok: true });

  // A second page that adds the symbol gets the price that is known at once.
  await markets.handle('POST', '/api/tv/watch', new URLSearchParams(), { client: 'c2', series: [], quotes: ['TVC:US10Y'] });
  const snapshot = events.filter((e) => e.client === 'c2' && e.event === 'tvquote');
  assert.equal(snapshot.length, 1);
  assert.equal(snapshot[0].data.q.lp, 4.5);
  assert.equal(sockets[0].of('quote_add_symbols').length, 1);

  // History for the page: milliseconds, the page it asked for, and whether there is more.
  const page = await markets.handle('GET', '/api/tv/bars', new URLSearchParams({ symbol: 'TVC:US10Y', interval: '1h', limit: '100' }), {});
  const body = page?.body as any;
  assert.equal(page?.status, 200);
  assert.equal(body.bars.length, 100);
  assert.equal(body.bars.at(-1)[0], end * 1000);
  assert.equal(body.hasMore, true);
  assert.equal(body.source, 'tradingview');
  assert.equal(body.info.description, 'United States 10 Year Government Bonds Yield');
  const older = await markets.handle('GET', '/api/tv/bars', new URLSearchParams({ symbol: 'TVC:US10Y', interval: '1h', limit: '100', before: String(body.bars[0][0]) }), {});
  assert.equal((older?.body as any).bars.at(-1)[0], body.bars[0][0] - 3_600_000);
  assert.equal(sockets[0].of('request_more_data').length, 0, 'served from what the series holds');

  assert.equal((await markets.handle('GET', '/api/tv/bars', new URLSearchParams({ symbol: 'BTCUSDT', interval: '1h' }), {}))?.status, 400);
  assert.equal((await markets.handle('GET', '/api/tv/bars', new URLSearchParams({ symbol: 'TVC:US10Y', interval: '7m' }), {}))?.status, 400);

  // The page's stream closes: its set is released, the other page's stays.
  markets.clientClosed('c1');
  assert.equal(feed.status().series[0].watchers, 0);
  sockets[0].say('qsd', [qs, { n: 'TVC:US10Y', s: 'ok', v: { lp: 4.6 } }]);
  assert.equal(events.at(-1)?.client, 'c2');
  markets.close();
  feed.close();
});

test('with the feed away, the named symbols come from Yahoo or FRED, said as such; the rest waits', async () => {
  const { feed, markets, fetched } = marketsHarness({ url: 'off' });
  const yahoo = await markets.handle('GET', '/api/tv/bars', new URLSearchParams({ symbol: 'TVC:US10Y', interval: '5m' }), {});
  const y = yahoo?.body as any;
  assert.equal(yahoo?.status, 200);
  assert.equal(y.source, 'yahoo');
  assert.equal(y.live, false);
  assert.deepEqual(y.bars, [[1_799_990_000_000, 4.1, 4.3, 4.0, 4.2, 0], [1_799_990_300_000, 4.2, 4.4, 4.1, 4.3, 0]]);
  assert.equal(y.info.delay, 900);
  assert.match(fetched[0], /finance\/chart\/%5ETNX\?interval=5m/);
  const fredAnswer = await markets.handle('GET', '/api/tv/bars', new URLSearchParams({ symbol: 'TVC:US02Y', interval: '1d' }), {});
  const f = fredAnswer?.body as any;
  assert.equal(f.source, 'fred');
  assert.deepEqual(f.bars.map((b: number[]) => [b[0], b[4]]), [[Date.UTC(2026, 10, 13), 4.1], [Date.UTC(2026, 10, 16), 4.2], [Date.UTC(2026, 10, 18), 4.3]]);
  // The same series again within the minute costs no request.
  const before = fetched.length;
  await markets.handle('GET', '/api/tv/bars', new URLSearchParams({ symbol: 'TVC:US10Y', interval: '5m' }), {});
  assert.equal(fetched.length, before);
  // Not covered: an intraday chart of the 2 year yield, a stock.
  assert.equal((await markets.handle('GET', '/api/tv/bars', new URLSearchParams({ symbol: 'TVC:US02Y', interval: '5m' }), {}))?.status, 503);
  assert.equal((await markets.handle('GET', '/api/tv/bars', new URLSearchParams({ symbol: 'NASDAQ:AAPL', interval: '1d' }), {}))?.status, 503);
  markets.close();
  feed.close();
});

// ---------------------------------------------------------------------------
// FRED, Yahoo, the symbol search
// ---------------------------------------------------------------------------

test('FRED: the CSV, the recession stretches, one fetch a day', async () => {
  const csv = 'observation_date,USRECD\n2007-11-30,0\n2007-12-01,1\n2007-12-02,1\n2009-06-30,1\n2009-07-01,0\n2020-03-01,1\n2020-04-30,1\n2020-05-01,0\n2026-11-01,1\n';
  const rows = parseFredCsv(csv);
  assert.equal(rows.length, 9);
  assert.deepEqual(recessionPeriods(rows), [
    [Date.UTC(2007, 11, 1), Date.UTC(2009, 5, 30)],
    [Date.UTC(2020, 2, 1), Date.UTC(2020, 3, 30)],
    [Date.UTC(2026, 10, 1), null],
  ]);
  assert.deepEqual(parseFredCsv('observation_date,X\n2026-01-01,.\n2026-01-02,1.5\n'), [[Date.UTC(2026, 0, 2), 1.5]]);
  let calls = 0;
  const clock = { now: 1_800_000_000_000 };
  const fred = new Fred({ cacheDir: null, log: () => {}, now: () => clock.now, fetchImpl: (async () => (calls++, new Response(csv))) as unknown as typeof fetch });
  assert.equal((await fred.recessions()).periods.length, 3);
  await fred.recessions();
  clock.now += 23 * 3_600_000;
  await fred.series('USRECD');
  assert.equal(calls, 1);
  clock.now += 2 * 3_600_000;
  await fred.series('USRECD');
  assert.equal(calls, 2);
  await assert.rejects(fred.series('not a series'));
});

test('fallback bars: Yahoo rows without a close are left out, FRED days fold into weeks and months', () => {
  assert.deepEqual(yahooBars({ chart: { result: [{ timestamp: [10, 20], indicators: { quote: [{ open: [1, null], high: [2, null], low: [0.5, null], close: [1.5, null], volume: [7, null] }] } }] } }), [[10, 1, 2, 0.5, 1.5, 7]]);
  assert.deepEqual(yahooBars({}), []);
  const rows: Array<[number, number]> = [[Date.UTC(2026, 10, 13), 4.1], [Date.UTC(2026, 10, 16), 4.2], [Date.UTC(2026, 10, 18), 4.0]];
  assert.deepEqual(fredBars(rows, '1W'), [[Date.UTC(2026, 10, 9) / 1000, 4.1, 4.1, 4.1, 4.1, 0], [Date.UTC(2026, 10, 16) / 1000, 4.2, 4.2, 4.0, 4.0, 0]]);
  assert.deepEqual(fredBars(rows, '1M'), [[Date.UTC(2026, 10, 1) / 1000, 4.1, 4.2, 4.0, 4.0, 0]]);
});

test('symbol search: ids with the prefix where the row has one, futures by their first contract, one request per query', async () => {
  assert.deepEqual(searchRowOf({ symbol: '<em>SPX</em>', description: 'S&P 500', type: 'index', exchange: 'SP', logoid: 'indices/s-and-p-500', source_logoid: 'source/SP', source_id: 'SP', country: 'US', typespecs: ['main'] }), {
    symbol: 'SP:SPX', ticker: 'SPX', description: 'S&P 500', exchange: 'SP', type: 'index', typespecs: ['main'], logoid: 'indices/s-and-p-500', logoids: undefined, sourceLogoid: 'source/SP', sourceId: 'SP', country: 'US', currency: undefined,
  });
  assert.equal(searchRowOf({ symbol: 'SPX', description: 'x', type: 'fund', exchange: 'Euronext Paris', prefix: 'EURONEXT' })?.symbol, 'EURONEXT:SPX');
  assert.equal(searchRowOf({ symbol: '<em>ES</em>', description: 'E-mini S&P 500 Futures', type: 'futures', exchange: 'CME', source_id: 'CME_MINI', contracts: [{ symbol: '<em>ES</em>1!', prefix: 'CME_MINI', typespecs: ['continuous'] }] })?.symbol, 'CME_MINI:ES1!');
  assert.deepEqual(searchRowOf({ symbol: 'EURUSD', description: 'Euro / U.S. Dollar', type: 'forex', exchange: 'FX_IDC', 'base-currency-logoid': 'country/EU', 'currency-logoid': 'country/US' })?.logoids, ['country/EU', 'country/US']);
  assert.equal(searchRowOf({ symbol: 'USINTR', description: 'United States Interest Rate', type: 'economic', exchange: 'ECONOMICS', source_id: 'USFR' })?.symbol, 'ECONOMICS:USINTR');
  assert.equal(searchRowOf({ symbol: 'ES', description: 'US 500 Future', type: 'futures', exchange: 'Capital.com', source_id: 'CAPITALCOM' })?.symbol, 'CAPITALCOM:ES');
  assert.equal(searchRowOf({ description: 'no symbol' }), null);

  const urls: string[] = [];
  const clock = { now: 1_800_000_000_000 };
  const search = new TvSearch({
    log: () => {},
    now: () => clock.now,
    fetchImpl: (async (url: string) => (urls.push(String(url)), Response.json({ symbols: [{ symbol: '<em>VIX</em>', description: 'CBOE Volatility Index', type: 'index', exchange: 'CBOE' }, { symbol: 'VIX', description: 'twice', type: 'index', exchange: 'CBOE' }] }))) as unknown as typeof fetch,
  });
  const [a, b] = await Promise.all([search.search('vix', 'index', ''), search.search('VIX ', 'index', '')]);
  assert.deepEqual(a.map((r) => r.symbol), ['CBOE:VIX']);
  assert.equal(a, b);
  await search.search('VIX', 'index', '');
  assert.equal(urls.length, 1);
  assert.match(urls[0], /text=vix&hl=1&exchange=&lang=en&search_type=index/);
  // Thirty a minute, then "busy" until the minute has passed.
  for (let i = 0; i < 29; i++) {
    clock.now += 500;
    await search.search(`Q${i}`, '', '');
  }
  await assert.rejects(search.search('ONE MORE', '', ''), /Too many searches/);
  clock.now += 61_000;
  assert.equal((await search.search('ONE MORE', '', '')).length, 1);
});
