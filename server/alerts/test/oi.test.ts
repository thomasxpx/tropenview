import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { coarsenOi, DAY, formatOiLine, HOUR, isHlCoin, isOkxSwap, mergeOi, MINUTE, oiDueAt, oiPeriodFor, parseOiLines, thinOi, type OiRow } from '../../../src/shared/oi.ts';
import { OpenInterest } from '../oi.ts';

const T0 = Date.UTC(2026, 10, 19, 12, 0, 0);
const M5 = 5 * MINUTE;

interface Call {
  url: string;
  body: unknown;
}

/** A Hyperliquid and an OKX that answer from tables and count what they were asked. */
function world(start = T0) {
  const calls: Call[] = [];
  const state = { now: start, hlStatus: 200, okxStatus: 200, oi: { BTC: 37000, ETH: 900000, 'xyz:AAPL': 5000 } as Record<string, number>, okxRows: [] as OiRow[], okxCode: '0', okxRatio: [] as OiRow[], okxRatioStatus: 200 };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, body });
    if (url.startsWith('https://hl.test')) {
      if (state.hlStatus !== 200) return new Response('slow down', { status: state.hlStatus });
      const dex = body?.dex ?? '';
      const names = Object.keys(state.oi).filter((c) => (c.includes(':') ? c.split(':')[0] : '') === dex);
      // A coin nobody watches comes along in the same answer.
      const universe = [{ name: dex ? `${dex}:OTHER` : 'OTHER' }, ...names.map((name) => ({ name }))];
      const ctxs = [{ openInterest: '1', markPx: '1' }, ...names.map((name) => ({ openInterest: String(state.oi[name]), markPx: '64000.5' }))];
      return new Response(JSON.stringify([{ universe }, ctxs]), { status: 200 });
    }
    if (state.okxStatus !== 200) return new Response('{}', { status: state.okxStatus });
    if (state.okxCode !== '0') return new Response(JSON.stringify({ code: state.okxCode, msg: "Instrument ID doesn't exist", data: [] }), { status: 200 });
    const u = new URL(url);
    if (u.pathname.endsWith('/long-short-account-ratio-contract')) {
      if (state.okxRatioStatus !== 200) return new Response('{}', { status: state.okxRatioStatus });
      return new Response(JSON.stringify({ code: '0', data: state.okxRatio.slice(-Number(u.searchParams.get('limit'))).reverse().map(([t, r]) => [String(t), String(r)]) }), { status: 200 });
    }
    const end = Number(u.searchParams.get('end')) || Infinity;
    const limit = Number(u.searchParams.get('limit'));
    const page = state.okxRows.filter((r) => r[0] < end).slice(-limit).reverse();
    return new Response(JSON.stringify({ code: '0', data: page.map(([t, oi]) => [String(t), String(oi * 100), String(oi), String(oi * 64000)]) }), { status: 200 });
  }) as typeof fetch;
  return { calls, state, fetchImpl };
}

const tmp = () => mkdtempSync(join(tmpdir(), 'openview-oi-test-'));
const make = (w: ReturnType<typeof world>, dir: string | null, seed = ['BTC']) =>
  new OpenInterest({ dir, log: () => undefined, hlUrl: 'https://hl.test', okxUrl: 'https://okx.test', seed, fetchImpl: w.fetchImpl, now: () => w.state.now, gapMs: 0 });
const get = async (oi: OpenInterest, path: string, query: Record<string, string | number>) =>
  (await oi.handle('GET', path, new URLSearchParams(Object.entries(query).map(([k, v]): [string, string] => [k, String(v)])), {}))!;

test('oiPeriodFor: hourly open interest for every chart of an hour and more, its own period from 5 minutes, none below', () => {
  assert.deepEqual([MINUTE, 3 * MINUTE, M5, 15 * MINUTE, 30 * MINUTE, 45 * MINUTE, HOUR, 4 * HOUR, DAY, 7 * DAY].map(oiPeriodFor), [null, null, M5, 15 * MINUTE, 30 * MINUTE, 30 * MINUTE, HOUR, HOUR, HOUR, HOUR]);
});

test('coarsenOi keeps the last sample of every stretch that ends on the period; mergeOi joins two runs', () => {
  const rows: OiRow[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((i) => [T0 + i * M5, 100 + i]);
  // 12:00 belongs to the hour that ends there; 12:05 … 13:00 to the next; 13:05 opens a third.
  assert.deepEqual(coarsenOi(rows, HOUR), [[T0, 100], [T0 + HOUR, 112], [T0 + HOUR + M5, 113]]);
  // The recorder missed 13:00: the sample before it stands in, with its own time.
  assert.deepEqual(coarsenOi(rows.filter((r) => r[0] !== T0 + HOUR), HOUR), [[T0, 100], [T0 + 55 * MINUTE, 111], [T0 + HOUR + M5, 113]]);
  assert.deepEqual(coarsenOi(rows.slice(0, 4), 15 * MINUTE), [[T0, 100], [T0 + 15 * MINUTE, 103]]);
  assert.deepEqual(mergeOi([[1, 10], [2, 20]], [[3, 30]]), [[1, 10], [2, 20], [3, 30]]);
  assert.deepEqual(mergeOi([[1, 10], [2, 20], [4, 40]], [[2, 21], [3, 30]]), [[1, 10], [2, 21], [3, 30], [4, 40]]);
  assert.deepEqual(mergeOi([], [[2, 20], [1, 10]]), [[1, 10], [2, 20]]);
});

test('recorded samples are kept as they come for 60 days, one an hour after that, two years at most', () => {
  const now = T0 + 800 * DAY;
  const rows: Array<[number, number, number]> = [
    [T0, 1, 1], // older than two years
    [now - 100 * DAY, 2, 1], [now - 100 * DAY + M5, 3, 1], [now - 100 * DAY + HOUR, 4, 1], [now - 100 * DAY + HOUR + M5, 5, 1],
    [now - 10 * DAY, 6, 1], [now - 10 * DAY + M5, 7, 1],
  ];
  assert.deepEqual(thinOi(rows, now).map((r) => r[1]), [2, 4, 5, 6, 7]);
  assert.deepEqual(parseOiLines(`${formatOiLine([T0, 37000.5, 64000])}garbage\n${T0},1,1\n${formatOiLine([T0 + M5, 37010, 64010])}`), [[T0, 37000.5, 64000], [T0 + M5, 37010, 64010]]);
});

test('a series is asked for again once a new sample is due, and not within minutes of the last try', () => {
  // Hourly: due 90 s after the hour that follows the last sample.
  assert.equal(oiDueAt(T0, HOUR, T0 + MINUTE), T0 + HOUR + 90_000);
  // The sample did not come: again 10 minutes after the try, not at once.
  assert.equal(oiDueAt(T0, HOUR, T0 + HOUR + 2 * MINUTE), T0 + HOUR + 12 * MINUTE);
  assert.equal(oiDueAt(T0, M5, T0 + M5 + 2 * MINUTE), T0 + M5 + 2 * MINUTE + 150_000);
  assert.deepEqual(['BTC', 'kPEPE', 'xyz:AAPL', 'BTC-USD', '', 'a:b:c', 7].map(isHlCoin), [true, true, true, false, false, false, false]);
  assert.deepEqual(['BTC-USDT-SWAP', 'BTC-USDT', 'btc-usdt-swap', '1INCH-USDT-SWAP'].map(isOkxSwap), [true, false, false, true]);
});

test('the recorder: one request per dex for all its watched coins, a line per coin on disk, the series served coarsened', async () => {
  const dir = tmp();
  try {
    const w = world();
    const oi = make(w, dir);
    assert.deepEqual(oi.setWatch(['ETH', 'xyz:AAPL']).body, { ok: true, watching: 3, every: M5 });
    assert.deepEqual(oi.watched(), ['BTC', 'ETH', 'xyz:AAPL']);
    assert.equal(await oi.record(), 3);
    // Two dexes: two requests, whatever the number of coins.
    assert.deepEqual(w.calls.map((c) => c.body), [{ type: 'metaAndAssetCtxs' }, { type: 'metaAndAssetCtxs', dex: 'xyz' }]);
    for (let i = 1; i <= 13; i++) {
      w.state.now = T0 + i * M5 + 5000;
      w.state.oi.BTC = 37000 + i * 10;
      await oi.record();
    }
    assert.equal(w.calls.length, 28);
    assert.equal(oi.stats.hlRequests, 28);
    const lines = readFileSync(join(dir, 'hl', 'BTC.csv'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 14);
    assert.equal(lines[0], `${T0},37000,64000.5`);
    assert.equal(lines[13], `${T0 + 13 * M5},37130,64000.5`);
    assert.equal(readFileSync(join(dir, 'hl', 'xyz_AAPL.csv'), 'utf8').trim().split('\n').length, 14);
    const five = (await get(oi, '/api/oi/hl', { coin: 'BTC', period: M5 })).body as { rows: OiRow[]; first: number; last: number; samples: number; watched: boolean };
    assert.equal(five.rows.length, 14);
    assert.equal(five.first, T0);
    assert.equal(five.last, T0 + 13 * M5);
    assert.equal(five.watched, true);
    const hour = (await get(oi, '/api/oi/hl', { coin: 'BTC', period: HOUR })).body as { rows: OiRow[] };
    assert.deepEqual(hour.rows, [[T0, 37000], [T0 + HOUR, 37120], [T0 + HOUR + M5, 37130]]);
    assert.deepEqual(((await get(oi, '/api/oi/hl', { coin: 'BTC', period: HOUR, since: T0 + HOUR })).body as { rows: OiRow[] }).rows, [[T0 + HOUR + M5, 37130]]);
    // A coin nobody named has no series, and asking for it does not start one.
    const none = (await get(oi, '/api/oi/hl', { coin: 'DOGE', period: HOUR })).body as { rows: OiRow[]; first: number | null; watched: boolean };
    assert.deepEqual([none.rows.length, none.first, none.watched], [0, null, false]);
    assert.equal((await get(oi, '/api/oi/hl', { coin: 'BTC', period: MINUTE })).status, 400);
    assert.equal((await get(oi, '/api/oi/hl', { coin: 'BTC/USD', period: HOUR })).status, 400);
    oi.close();
    // A new start reads the list of coins and the samples back.
    const again = make(w, dir);
    assert.deepEqual(again.watched(), ['BTC', 'ETH', 'xyz:AAPL']);
    assert.equal(((await get(again, '/api/oi/hl', { coin: 'ETH', period: M5 })).body as { samples: number }).samples, 14);
    // The same moment twice gives one sample.
    assert.equal(await again.record(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the recorder stamps a sample off the 5 minute marks with its own second, and thins an old file when it reads it', async () => {
  const dir = tmp();
  try {
    const w = world(T0 + 2 * MINUTE + 3456);
    mkdirSync(join(dir, 'hl'), { recursive: true });
    // 100 days ago: three samples within one hour, of which the last stays.
    const old = T0 - 100 * DAY;
    writeFileSync(join(dir, 'hl', 'BTC.csv'), [formatOiLine([old + M5, 1, 1]), formatOiLine([old + 2 * M5, 2, 1]), formatOiLine([old + 3 * M5, 3, 1])].join(''));
    const oi = make(w, dir);
    assert.equal(await oi.record(), 1);
    const lines = readFileSync(join(dir, 'hl', 'BTC.csv'), 'utf8').trim().split('\n');
    assert.deepEqual(lines, [`${old + 3 * M5},3,1`, `${T0 + 2 * MINUTE + 3000},37000,64000.5`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a 429 from Hyperliquid stops the recorder for 10 minutes, twice as long the next time', async () => {
  const w = world();
  const oi = make(w, null);
  w.state.hlStatus = 429;
  assert.equal(await oi.record(), 0);
  assert.equal(w.calls.length, 1);
  w.state.hlStatus = 200;
  w.state.now = T0 + 9 * MINUTE;
  assert.equal(await oi.record(), 0);
  assert.equal(w.calls.length, 1, 'a request left during the pause');
  w.state.now = T0 + 10 * MINUTE + 1000;
  assert.equal(await oi.record(), 1);
  assert.equal(w.calls.length, 2);
  // A failure that is not a refusal costs one sample and no pause.
  w.state.hlStatus = 500;
  w.state.now = T0 + 15 * MINUTE;
  assert.equal(await oi.record(), 0);
  w.state.hlStatus = 200;
  w.state.now = T0 + 20 * MINUTE;
  assert.equal(await oi.record(), 1);
});

test('the list of watched coins: checked, renewed by the pages, dropped 30 days after the last page named a coin', async () => {
  const w = world();
  const oi = make(w, null, []);
  assert.deepEqual(oi.watched(), []);
  assert.equal(await oi.record(), 0);
  assert.equal(w.calls.length, 0, 'nothing to record, yet a request left');
  assert.equal(oi.setWatch(['BTC', 'BTC/USD']).status, 400);
  assert.equal(oi.setWatch('BTC').status, 400);
  assert.equal(oi.setWatch(Array.from({ length: 81 }, (_, i) => `C${i}`)).status, 400);
  assert.equal((await oi.handle('POST', '/api/oi/watch', new URLSearchParams(), { coins: ['BTC', 'ETH'] }))!.status, 200);
  w.state.now = T0 + 20 * DAY;
  oi.setWatch(['ETH']);
  w.state.now = T0 + 31 * DAY;
  assert.deepEqual(oi.watched(), ['ETH']);
  assert.equal((await oi.handle('GET', '/api/oi/nothing', new URLSearchParams(), {})), null);
});

test("OKX: the history is fetched once, page by page from the newest back; afterwards only the new samples, once one is due", async () => {
  const dir = tmp();
  try {
    const w = world(T0 + 10 * MINUTE);
    // 250 hourly samples up to 12:00.
    w.state.okxRows = Array.from({ length: 250 }, (_, i) => [T0 - (249 - i) * HOUR, 30000 + i] as OiRow);
    const oi = make(w, dir, []);
    const first = (await get(oi, '/api/oi/okx', { instId: 'BTC-USDT-SWAP', period: HOUR })).body as { rows: OiRow[]; none: boolean };
    assert.equal(first.rows.length, 250);
    assert.deepEqual(first.rows[0], [T0 - 249 * HOUR, 30000]);
    assert.deepEqual(first.rows[249], [T0, 30249]);
    assert.equal(first.none, false);
    // 100 + 100 + 50 rows: three requests, each older page asked for with `end`.
    assert.equal(w.calls.length, 3);
    assert.match(w.calls[0].url, /open-interest-history\?instId=BTC-USDT-SWAP&period=1H&limit=100$/);
    assert.match(w.calls[1].url, new RegExp(`&end=${T0 - 99 * HOUR}$`));
    // Asked again before a new sample is due: answered from what is kept.
    w.state.now = T0 + 50 * MINUTE;
    await get(oi, '/api/oi/okx', { instId: 'BTC-USDT-SWAP', period: HOUR });
    assert.equal(w.calls.length, 3);
    // 13:02: the 13:00 sample is due. One request, one row more.
    w.state.okxRows.push([T0 + HOUR, 30300]);
    w.state.now = T0 + HOUR + 2 * MINUTE;
    const next = (await get(oi, '/api/oi/okx', { instId: 'BTC-USDT-SWAP', period: HOUR, since: T0 })).body as { rows: OiRow[] };
    assert.equal(w.calls.length, 4);
    assert.deepEqual(next.rows, [[T0 + HOUR, 30300]]);
    // Two pages at the same moment share the one request.
    w.state.okxRows.push([T0 + 2 * HOUR, 30400]);
    w.state.now = T0 + 2 * HOUR + 2 * MINUTE;
    await Promise.all([get(oi, '/api/oi/okx', { instId: 'BTC-USDT-SWAP', period: HOUR }), get(oi, '/api/oi/okx', { instId: 'BTC-USDT-SWAP', period: HOUR })]);
    assert.equal(w.calls.length, 5);
    // A new start of the service has the series on disk: no request.
    const again = make(w, dir, []);
    const kept = (await get(again, '/api/oi/okx', { instId: 'BTC-USDT-SWAP', period: HOUR })).body as { rows: OiRow[] };
    assert.equal(kept.rows.length, 252);
    assert.equal(w.calls.length, 5);
    assert.equal((await get(oi, '/api/oi/okx', { instId: 'BTC-USDT', period: HOUR })).status, 400);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('OKX: an instrument it does not know is asked for once a day; a 429 closes OKX for 5 minutes', async () => {
  const w = world();
  const oi = make(w, null, []);
  w.state.okxCode = '51001';
  const none = await get(oi, '/api/oi/okx', { instId: 'NOPE-USDT-SWAP', period: HOUR });
  assert.deepEqual([none.status, (none.body as { none: boolean }).none, (none.body as { rows: OiRow[] }).rows.length], [200, true, 0]);
  w.state.now = T0 + HOUR;
  await get(oi, '/api/oi/okx', { instId: 'NOPE-USDT-SWAP', period: HOUR });
  assert.equal(w.calls.length, 1);
  w.state.okxCode = '0';
  w.state.okxStatus = 429;
  assert.equal((await get(oi, '/api/oi/okx', { instId: 'BTC-USDT-SWAP', period: HOUR })).status, 502);
  assert.equal(w.calls.length, 2);
  w.state.okxStatus = 200;
  w.state.okxRows = [[T0, 5]];
  w.state.now = T0 + HOUR + 3 * MINUTE;
  assert.equal((await get(oi, '/api/oi/okx', { instId: 'BTC-USDT-SWAP', period: HOUR })).status, 502, 'asked during the pause');
  assert.equal(w.calls.length, 2);
  w.state.now = T0 + HOUR + 6 * MINUTE;
  assert.equal(((await get(oi, '/api/oi/okx', { instId: 'BTC-USDT-SWAP', period: HOUR })).body as { rows: OiRow[] }).rows.length, 1);
});

test("the derivatives block's OKX numbers: 30 hours in coins and dollars plus the newest long/short ratio, two requests, then none until the next hourly sample is due", async () => {
  const w = world(T0 + 10 * MINUTE);
  w.state.okxRows = Array.from({ length: 250 }, (_, i) => [T0 - (249 - i) * HOUR, 30000 + i] as OiRow);
  w.state.okxRatio = [[T0 - HOUR, 2.1], [T0, 1.98]];
  const oi = make(w, null, []);
  type Derivs = { instId: string; oi: Array<[number, number, number]>; ratio: OiRow | null; none: boolean };
  const first = (await get(oi, '/api/oi/okx-derivs', { instId: 'BTC-USDT-SWAP' })).body as Derivs;
  assert.equal(first.oi.length, 30);
  // [time, base coin, dollars], oldest first.
  assert.deepEqual(first.oi[0], [T0 - 29 * HOUR, 30220, 30220 * 64000]);
  assert.deepEqual(first.oi[29], [T0, 30249, 30249 * 64000]);
  assert.deepEqual(first.ratio, [T0, 1.98]);
  assert.equal(first.none, false);
  assert.equal(w.calls.length, 2);
  assert.match(w.calls[0].url, /open-interest-history\?instId=BTC-USDT-SWAP&period=1H&limit=30$/);
  assert.match(w.calls[1].url, /long-short-account-ratio-contract\?instId=BTC-USDT-SWAP&period=1H&limit=1$/);
  // The block reads every 5 minutes: nothing is asked of OKX until 13:00's sample is due.
  for (const minutes of [15, 30, 59]) {
    w.state.now = T0 + minutes * MINUTE;
    await get(oi, '/api/oi/okx-derivs', { instId: 'BTC-USDT-SWAP' });
  }
  assert.equal(w.calls.length, 2);
  w.state.okxRows.push([T0 + HOUR, 30300]);
  w.state.okxRatio.push([T0 + HOUR, 1.9]);
  w.state.now = T0 + HOUR + 2 * MINUTE;
  const next = (await Promise.all([get(oi, '/api/oi/okx-derivs', { instId: 'BTC-USDT-SWAP' }), get(oi, '/api/oi/okx-derivs', { instId: 'BTC-USDT-SWAP' })]))[1].body as Derivs;
  // Two pages at the same moment share the two requests.
  assert.equal(w.calls.length, 4);
  assert.deepEqual(next.oi[29], [T0 + HOUR, 30300, 30300 * 64000]);
  assert.deepEqual(next.ratio, [T0 + HOUR, 1.9]);
  // The ratio fails: the open interest still serves, with the ratio kept from before.
  w.state.okxRows.push([T0 + 2 * HOUR, 30400]);
  w.state.okxRatioStatus = 500;
  w.state.now = T0 + 2 * HOUR + 2 * MINUTE;
  const partial = (await get(oi, '/api/oi/okx-derivs', { instId: 'BTC-USDT-SWAP' })).body as Derivs;
  assert.deepEqual(partial.oi[29], [T0 + 2 * HOUR, 30400, 30400 * 64000]);
  assert.deepEqual(partial.ratio, [T0 + HOUR, 1.9]);
  assert.equal((await get(oi, '/api/oi/okx-derivs', { instId: 'BTC-USDT' })).status, 400);
});

test("the derivatives block's OKX numbers: a swap OKX does not have is asked for once a day; OKX down answers 502 and keeps nothing", async () => {
  const w = world();
  w.state.okxCode = '51001';
  const oi = make(w, null, []);
  const none = (await get(oi, '/api/oi/okx-derivs', { instId: 'NOPE-USDT-SWAP' })).body as { oi: unknown[]; ratio: unknown; none: boolean };
  assert.deepEqual(none, { instId: 'NOPE-USDT-SWAP', oi: [], ratio: null, none: true } as unknown as typeof none);
  assert.equal(w.calls.length, 1);
  w.state.now = T0 + 6 * HOUR;
  await get(oi, '/api/oi/okx-derivs', { instId: 'NOPE-USDT-SWAP' });
  assert.equal(w.calls.length, 1);
  w.state.now = T0 + DAY + MINUTE;
  await get(oi, '/api/oi/okx-derivs', { instId: 'NOPE-USDT-SWAP' });
  assert.equal(w.calls.length, 2);
  w.state.okxCode = '0';
  w.state.okxStatus = 503;
  const down = await get(oi, '/api/oi/okx-derivs', { instId: 'ETH-USDT-SWAP' });
  assert.equal(down.status, 502);
});

test('the recording with its mark price (px=1): what the derivatives block turns into the dollars of an hour and a day ago', async () => {
  const w = world(T0);
  const oi = make(w, null, ['BTC']);
  for (let i = 0; i <= 13; i++) {
    w.state.now = T0 + i * M5;
    w.state.oi.BTC = 37000 + i;
    await oi.record();
  }
  const withMark = (await get(oi, '/api/oi/hl', { coin: 'BTC', period: HOUR, px: 1 })).body as { rows: number[][]; watched: boolean };
  // The hours as coarsenOi keeps them (12:00, 13:00 and the sample of the running hour), each with its mark.
  assert.deepEqual(withMark.rows, [[T0, 37000, 64000.5], [T0 + HOUR, 37012, 64000.5], [T0 + HOUR + M5, 37013, 64000.5]]);
  assert.equal(withMark.watched, true);
  const plain = (await get(oi, '/api/oi/hl', { coin: 'BTC', period: HOUR })).body as { rows: number[][] };
  assert.deepEqual(plain.rows, [[T0, 37000], [T0 + HOUR, 37012], [T0 + HOUR + M5, 37013]]);
});
