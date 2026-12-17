import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { anchoredVwap, barIndexAt, developingLevels, profileInterval, profileLayout, profileLevels, upBars, volumeProfile } from '../../src/chart/drawings/tools/volumeMath.ts';
import type { VBar } from '../../src/chart/drawings/tools/volumeMath.ts';

/** TradingView's own answers (see the file's `source`), which the arithmetic has to give again. */
const TV = JSON.parse(readFileSync(new URL('./volume-tv.json', import.meta.url), 'utf8'));
const bar = (r: number[]): VBar => ({ timestamp: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] });
const near = (a: number, b: number, tol: number, what: string): void => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} against TradingView's ${b}`);

test("anchored VWAP and its three bands are TradingView's, bar for bar", () => {
  const bars: VBar[] = TV.vwap.bars.map(bar);
  const rows = anchoredVwap(bars, TV.vwap.start, { source: 5, percent: false, bands: [1, 2, 3].map((mult) => ({ on: true, mult })) });
  assert.equal(rows.length, TV.vwap.plots.length);
  rows.forEach((row, i) => {
    const [time, vwap, u1, l1, u2, l2, u3, l3] = TV.vwap.plots[i] as number[];
    assert.equal(row.time, time);
    near(row.vwap, vwap, 1e-6, `VWAP of bar ${i}`);
    [u1, u2, u3].forEach((v, k) => near(row.upper[k], v, 1e-6, `upper band ${k + 1} of bar ${i}`));
    [l1, l2, l3].forEach((v, k) => near(row.lower[k], v, 1e-6, `lower band ${k + 1} of bar ${i}`));
  });
  // On its first bar it is that bar's source, and the bands sit on it.
  near(rows[0].vwap, (bars[0].high + bars[0].low + bars[0].close) / 3, 1e-9, 'the VWAP of its first bar');
  near(rows[0].upper[0], rows[0].vwap, 1e-9, 'the first upper band');
});

test('anchored VWAP: a band that is off is not a number, percentage bands are per cent of the VWAP, the anchor is the bar its time falls in', () => {
  const bars: VBar[] = TV.vwap.bars.map(bar);
  const rows = anchoredVwap(bars, bars[10].timestamp + 60_000, { source: 3, percent: true, bands: [{ on: true, mult: 2 }, { on: false, mult: 3 }] });
  assert.equal(rows.length, bars.length - 10);
  assert.equal(rows[0].time, bars[10].timestamp);
  near(rows[0].vwap, bars[10].close, 1e-9, 'the VWAP of its first bar, on the close');
  const last = rows[rows.length - 1];
  near(last.upper[0], last.vwap * 1.02, 1e-9, 'the upper band at 2%');
  near(last.lower[0], last.vwap * 0.98, 1e-9, 'the lower band at 2%');
  assert.ok(Number.isNaN(last.upper[1]) && Number.isNaN(last.lower[1]));
  assert.equal(barIndexAt(bars, bars[0].timestamp - 1), 0);
  assert.equal(barIndexAt(bars, bars[bars.length - 1].timestamp + 1e9), bars.length - 1);
  assert.equal(barIndexAt([], 5), -1);
});

test("the interval a profile is built from: TradingView's choices", () => {
  const minutes: Record<string, number> = { '15m': 15, '1h': 60, '4h': 240 };
  for (const c of TV.intervals as Array<{ chart: string; bars: number; used: string }>) {
    assert.equal(profileInterval(c.bars * minutes[c.chart]), c.used, `${c.bars} bars of ${c.chart}`);
  }
  // Fewer than 5000 bars; an interval the source does not have is passed over; nothing fits a range of decades.
  assert.equal(profileInterval(4999), '1m');
  assert.equal(profileInterval(5000), '5m');
  assert.equal(profileInterval(5000 * 5), '15m');
  assert.equal(profileInterval(100, (iv) => iv !== '1m'), '5m');
  assert.equal(profileInterval(5000 * 1440), null);
});

test("the rows of a range: TradingView's row size and first row, by number of rows and by ticks", () => {
  for (const c of TV.layouts as Array<{ low: number; high: number; rows: number; base: number; step: number; count: number }>) {
    const layout = profileLayout(c.low, c.high, { ticksPerRow: false, rows: c.rows, tick: 0.01, vaVolume: 70 });
    assert.ok(layout);
    assert.equal(layout.base, c.base);
    near(layout.step, c.step, 1e-9, `row size of ${c.low} to ${c.high}`);
    assert.equal(layout.count, c.count);
  }
  const t = TV.ticks;
  const layout = profileLayout(t.low, t.high, { ticksPerRow: true, rows: t.rows, tick: 0.01, vaVolume: 70 });
  assert.ok(layout);
  near(layout.base, t.base, 1e-9, 'the first row by ticks');
  near(layout.step, t.step, 1e-9, 'the row size by ticks');
  assert.equal(layout.count, t.count);
  // Its levels from its rows' totals: the middle of the busiest row, the edges of the value area.
  const totals = (t.totals as number[][]).map((r) => r[1]);
  const levels = profileLevels(totals, totals.map(() => 0), layout, 70);
  near(levels.poc, t.poc, 1e-9, 'POC by ticks');
  near(levels.vah, t.vah, 1e-9, 'VAH by ticks');
  near(levels.val, t.val, 1e-9, 'VAL by ticks');
  // A range that is one price still has rows; more rows than can be drawn has none.
  assert.equal(profileLayout(100, 100, { ticksPerRow: false, rows: 24, tick: 0.01, vaVolume: 70 })?.step, 0.01);
  assert.equal(profileLayout(1, 100000, { ticksPerRow: true, rows: 1, tick: 0.01, vaVolume: 70 }), null);
});

test("the developing POC and value area are TradingView's on every closed bar", () => {
  const p = TV.profile;
  const sub: VBar[] = p.sub.map(bar);
  const dev = developingLevels(p.times, sub, { ticksPerRow: false, rows: 24, tick: p.tick, vaVolume: 70 });
  assert.equal(dev.length, p.times.length);
  (p.developing as number[][]).forEach(([time, poc, vah, val], i) => {
    assert.equal(dev[i].time, time);
    near(dev[i].poc, poc, 1e-6, `developing POC of bar ${i}`);
    near(dev[i].vah, vah, 1e-6, `developing VAH of bar ${i}`);
    near(dev[i].val, val, 1e-6, `developing VAL of bar ${i}`);
  });
});

test("the profile's rows are TradingView's: up and down volume of every row the forming bar had not reached", () => {
  const p = TV.profile;
  const sub: VBar[] = p.sub.map(bar);
  const profile = volumeProfile(sub, { ticksPerRow: false, rows: 24, tick: p.tick, vaVolume: 70 });
  assert.ok(profile);
  const rows = p.rows as number[][];
  assert.equal(profile.count, rows.length);
  assert.deepEqual([profile.low, profile.high], p.box);
  let compared = 0;
  rows.forEach(([low, high, up, down], i) => {
    near(profile.base + i * profile.step, low, 1e-6, `low of row ${i}`);
    near(profile.base + (i + 1) * profile.step, high, 1e-6, `high of row ${i}`);
    // The last bar went on trading between TradingView's answer and Binance's: its rows are left out.
    if (high >= p.forming.low - profile.step && low <= p.forming.high + profile.step) return;
    near(profile.up[i], up, 1e-3, `up volume of row ${i}`);
    near(profile.down[i], down, 1e-3, `down volume of row ${i}`);
    compared++;
  });
  assert.ok(compared >= 12, `${compared} rows compared`);
});

test('up or down: by the close against the open, a level bar by the close before it', () => {
  const mk = (open: number, close: number): VBar => ({ timestamp: 0, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 1 });
  assert.deepEqual(upBars([mk(1, 2), mk(2, 2), mk(2, 1), mk(1, 1), mk(3, 3), mk(3, 3), mk(2, 2)]), [true, true, false, false, true, true, false]);
});

test('value area: the larger neighbour is taken while the area stays within its share; a bar of one price goes to its row', () => {
  const layout = { base: 0, step: 1, count: 5 };
  const zeros = [0, 0, 0, 0, 0];
  // 10 of 30 in the middle; 70% is 21: 8 above fits (18), then 7 below would make 25.
  const levels = profileLevels([2, 7, 10, 8, 3], zeros, layout, 70);
  assert.deepEqual([levels.pocRow, levels.vaFrom, levels.vaTo], [2, 2, 3]);
  assert.deepEqual([levels.poc, levels.vah, levels.val, levels.total], [2.5, 4, 2, 30]);
  assert.deepEqual([profileLevels([2, 7, 10, 8, 3], zeros, layout, 100).vaFrom, profileLevels([2, 7, 10, 8, 3], zeros, layout, 100).vaTo], [0, 4]);
  assert.deepEqual([profileLevels([2, 7, 10, 8, 3], zeros, layout, 0).vaFrom, profileLevels([2, 7, 10, 8, 3], zeros, layout, 0).vaTo], [2, 2]);
  const flat = volumeProfile([{ timestamp: 0, open: 5, high: 5, low: 5, close: 5, volume: 9 }, { timestamp: 1, open: 5, high: 7, low: 5, close: 7, volume: 4 }], { ticksPerRow: true, rows: 100, tick: 0.01, vaVolume: 70 });
  assert.ok(flat);
  assert.deepEqual([flat.base, flat.count], [5, 3]);
  // The flat bar's volume is down volume (it closed where the bar before... there is none: up), the other's is spread over two rows.
  near(flat.up[0] + flat.down[0], 9 + 2, 1e-9, 'the first row');
  near(flat.up[1], 2, 1e-9, 'the second row');
});
