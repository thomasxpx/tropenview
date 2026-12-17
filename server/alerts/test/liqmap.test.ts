import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  alignOi,
  buildLiqField,
  formatSpan,
  formatUsdCompact,
  LIQ_DEFAULTS,
  liqBandField,
  liqClusters,
  liqColor,
  liqLevel,
  liqValueAt,
  longLiqPrice,
  niceStep,
  shortLiqPrice,
  usableTiers,
  type LiqBar,
  type LiqField,
  type LiqSettings,
} from '../../../src/shared/liqmap.ts';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 2);
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b)), `${a} is not ${b}`);

/** A bar that opens, closes and trades at one price unless told otherwise. */
const bar = (i: number, close: number, more: Partial<LiqBar> = {}): LiqBar => ({ timestamp: T0 + i * H, open: close, high: close, low: close, close, volume: 100, ...more });
const cell = (f: LiqField, barIndex: number, price: number): number => {
  const c = barIndex - f.start;
  const r = Math.floor((price - f.priceMin) / f.step);
  return c >= 0 && c < f.cols && r >= 0 && r < f.rows ? f.heat[c * f.rows + r] : 0;
};
const column = (f: LiqField, barIndex: number): number => {
  let sum = 0;
  for (let r = 0; r < f.rows; r++) sum += f.heat[(barIndex - f.start) * f.rows + r];
  return sum;
};
/** One tier, a bucket of 1: every level has its own row. */
const ONE: LiqSettings = { ...LIQ_DEFAULTS, tiers: [{ leverage: 10, weight: 1, mmr: 0.005 }], step: 1 };

test('liquidation price: entry × (1 − 1/leverage + mmr) for a long, entry × (1 + 1/leverage − mmr) for a short', () => {
  near(longLiqPrice(100, { leverage: 100, weight: 1, mmr: 0.005 }), 99.5);
  near(shortLiqPrice(100, { leverage: 100, weight: 1, mmr: 0.005 }), 100.5);
  near(longLiqPrice(64000, { leverage: 10, weight: 1, mmr: 0.005 }), 57920);
  near(shortLiqPrice(64000, { leverage: 10, weight: 1, mmr: 0.005 }), 70080);
  near(longLiqPrice(100, { leverage: 25, weight: 1, mmr: 0 }), 96);
  // The defaults: four tiers, weights that add up to 1 once scaled.
  const tiers = usableTiers(LIQ_DEFAULTS.tiers);
  assert.deepEqual(tiers.map((t) => t.leverage), [10, 25, 50, 100]);
  near(tiers.reduce((a, t) => a + t.weight, 0), 1);
  near(tiers[0].weight, 0.3);
  // A tier without weight is off; one whose margin is not above the maintenance rate can never be liquidated.
  assert.deepEqual(usableTiers([{ leverage: 10, weight: 0, mmr: 0.005 }, { leverage: 200, weight: 5, mmr: 0.005 }, { leverage: 20, weight: 5, mmr: 0.01 }]).map((t) => [t.leverage, t.weight]), [[20, 1]]);
});

test('alignOi: open interest at each bar\'s close, on the line between two samples, flat after the last, none before the first', () => {
  const times = [0, 1, 2, 3, 4, 5].map((i) => T0 + i * H);
  // Samples every two hours: 100 at T0+2h, 140 at T0+4h.
  const rows: Array<[number, number]> = [[T0 + 2 * H, 100], [T0 + 4 * H, 140]];
  const out = alignOi(times, H, rows);
  assert.ok(Number.isNaN(out[0])); // closes at +1h, before the first sample
  assert.deepEqual(out.slice(1), [100, 120, 140, 140, 140]);
  assert.deepEqual(alignOi(times, H, []).every(Number.isNaN), true);
  // Samples on the bars' own grid are taken as they are.
  assert.deepEqual(alignOi(times.slice(0, 3), H, [[T0 + H, 7], [T0 + 2 * H, 8], [T0 + 3 * H, 9]]), [7, 8, 9]);
});

test('niceStep rounds up to 1, 2, 2.5 or 5 times a power of ten', () => {
  assert.deepEqual([0.7, 1, 1.2, 2.2, 3, 7, 32, 0.031, 260].map(niceStep), [1, 1, 2, 2.5, 5, 10, 50, 0.05, 500]);
});

test('open interest that rises is positions opened at the bar\'s typical price, half long and half short, at each tier\'s level', () => {
  // Bar 2: OI +10 contracts, typical price (101 + 99 + 100) / 3 = 100: 1000 USD of new positions.
  const bars = [bar(0, 100), bar(1, 100), bar(2, 100, { high: 101, low: 99 }), bar(3, 100)];
  const f = buildLiqField(bars, [50, 50, 60, 60], { ...LIQ_DEFAULTS, step: 0.5 })!;
  assert.equal(f.start, 1);
  assert.equal(f.cols, 3);
  assert.equal(column(f, 1), 0);
  // 500 a side over 30 / 30 / 25 / 15 per cent; levels at 90.5, 96.5, 98.5, 99.5 and 109.5, 103.5, 101.5, 100.5.
  const expected: Array<[number, number]> = [[90.5, 150], [96.5, 150], [98.5, 125], [99.5, 75], [109.5, 150], [103.5, 150], [101.5, 125], [100.5, 75]];
  for (const [price, usd] of expected) near(cell(f, 2, price), usd);
  near(column(f, 2), 1000);
  near(f.totals.opened, 1000);
  assert.equal(f.max, 150);
  // Nothing traded through them at bar 3: all still there.
  near(column(f, 3), 1000);
  // The close as the entry price instead.
  const g = buildLiqField([bar(0, 100), bar(1, 100), bar(2, 102, { high: 104, low: 99 }), bar(3, 102)], [50, 50, 60, 60], { ...ONE, entry: 'close' })!;
  near(cell(g, 2, 102 * 0.905), 510);
  near(cell(g, 2, 102 * 1.095), 510);
});

test('a bucket is cleared once a later bar trades through it; the others stay', () => {
  // Opened at 100 on bar 1: long level 90.5, short level 109.5 (10x, mmr 0.5 %).
  const bars = [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 95, { high: 100, low: 90 }), bar(4, 95), bar(5, 111, { high: 111, low: 95 }), bar(6, 111)];
  const f = buildLiqField(bars, [50, 60, 60, 60, 60, 60, 60], ONE)!;
  near(cell(f, 1, 90.5), 500);
  near(cell(f, 2, 90.5), 500);
  // Bar 3 trades down to 90: the longs at 90.5 are liquidated, the shorts at 109.5 are not.
  assert.equal(cell(f, 3, 90.5), 0);
  assert.equal(cell(f, 4, 90.5), 0);
  near(cell(f, 3, 109.5), 500);
  near(cell(f, 4, 109.5), 500);
  // Bar 5 trades up through 109.5.
  assert.equal(cell(f, 5, 109.5), 0);
  assert.equal(column(f, 6), 0);
  near(f.totals.liquidated, 1000);
  assert.deepEqual([...f.liveLong].some((v) => v > 0) || [...f.liveShort].some((v) => v > 0), false);
});

test('a jump between two bars clears what lies between the close and the next bar', () => {
  // Bar 2 opens at 80 after a close at 100, without printing the prices between: the longs at 90.5 are gone all the same.
  const bars = [bar(0, 100), bar(1, 100), bar(2, 80, { open: 80, high: 81, low: 79 }), bar(3, 80)];
  const f = buildLiqField(bars, [50, 60, 60, 60], ONE)!;
  near(cell(f, 1, 90.5), 500);
  assert.equal(cell(f, 2, 90.5), 0);
  near(cell(f, 2, 109.5), 500);
});

test('open interest that falls takes the same share off every open bucket', () => {
  const bars = [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 100)];
  // +10 on bar 1, then 60 → 54 on bar 2: a tenth of all positions closed.
  const f = buildLiqField(bars, [50, 60, 54, 54], ONE)!;
  near(cell(f, 1, 90.5), 500);
  near(cell(f, 2, 90.5), 450);
  near(cell(f, 2, 109.5), 450);
  near(cell(f, 3, 90.5), 450);
  near(f.totals.closed, 100);
});

test('a fall that the bar\'s own liquidations explain is not taken off twice', () => {
  // Bar 1 opens 10 contracts at 100 (1000 USD). Bar 2 trades through the long level at 90.5 and liquidates 500 USD
  // there, about 5.52 contracts (500 / 90.5). OI falls by 5: the liquidations cover it, the shorts keep their heat.
  const bars = [bar(0, 100), bar(1, 100), bar(2, 95, { high: 100, low: 90 }), bar(3, 95)];
  const f = buildLiqField(bars, [50, 60, 55, 55], ONE)!;
  assert.equal(cell(f, 2, 90.5), 0);
  near(cell(f, 2, 109.5), 500);
  // OI falls by 11.52 instead: 6 contracts more than the liquidations, a tenth of the 60 that were open.
  const g = buildLiqField(bars, [50, 60, 60 - 6 - 500 / 90.5, 60 - 6 - 500 / 90.5], ONE)!;
  near(cell(g, 2, 109.5), 450, 1e-9);
});

test('the long and short split follows the taker buy share when asked to and the bars carry it', () => {
  const bars = [bar(0, 100), bar(1, 100, { volume: 200, takerBuyVolume: 150 }), bar(2, 100)];
  const f = buildLiqField(bars, [50, 60, 60], { ...ONE, split: 'taker' })!;
  near(cell(f, 1, 90.5), 750);
  near(cell(f, 1, 109.5), 250);
  // Bars without taker volume (Hyperliquid, Bybit, OKX): half each.
  const g = buildLiqField([bar(0, 100), bar(1, 100), bar(2, 100)], [50, 60, 60], { ...ONE, split: 'taker' })!;
  near(cell(g, 1, 90.5), 500);
  near(cell(g, 1, 109.5), 500);
});

test('with a half-life the heat fades by half over that time', () => {
  const bars = [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 100)];
  const f = buildLiqField(bars, [50, 60, 60, 60], { ...ONE, halfLifeMs: 2 * H })!;
  near(cell(f, 1, 90.5), 500);
  near(cell(f, 2, 90.5), 500 * Math.SQRT1_2);
  near(cell(f, 3, 90.5), 250);
});

test('a level the bar itself closed beyond is left out: those positions did not live to the bar\'s end', () => {
  // Typical price (104 + 96 + 97) / 3 = 99; the 100x long level is 98.505, above the close of 97.
  const bars = [bar(0, 100), bar(1, 97, { open: 100, high: 104, low: 96 }), bar(2, 97)];
  const f = buildLiqField(bars, [50, 60, 60], { ...LIQ_DEFAULTS, tiers: [{ leverage: 100, weight: 1, mmr: 0.005 }], step: 0.01 })!;
  assert.equal(cell(f, 1, 99 * 0.995), 0);
  near(cell(f, 1, 99 * 1.005), 495);
  near(f.totals.unplaced, 495);
  near(f.totals.opened, 495);
});

test('the field starts at the first bar whose open interest change is known, and holds at most maxCols bars', () => {
  const bars = Array.from({ length: 10 }, (_, i) => bar(i, 100));
  const oi = [NaN, NaN, NaN, 50, 60, 60, 60, 60, 60, 60];
  const f = buildLiqField(bars, oi, ONE)!;
  assert.equal(f.start, 4);
  assert.equal(f.cols, 6);
  near(cell(f, 4, 90.5), 500);
  assert.equal(buildLiqField(bars, bars.map(() => NaN), ONE), null);
  assert.equal(buildLiqField(bars, oi, { ...ONE, tiers: [] }), null);
  assert.equal(buildLiqField(bars.slice(0, 1), [50], ONE), null);
  const g = buildLiqField(bars, oi, { ...ONE, maxCols: 3 })!;
  assert.equal(g.start, 7);
  assert.equal(g.cols, 3);
});

test('the buckets cover every level of the bars, in at most maxRows rows of a round height', () => {
  // 300 bars wandering between 60000 and 66000 with a range of about 300 each.
  const bars: LiqBar[] = [];
  const oi: number[] = [];
  for (let i = 0; i < 300; i++) {
    const mid = 63000 + 3000 * Math.sin(i / 20);
    bars.push(bar(i, mid, { high: mid + 150, low: mid - 150 }));
    oi.push(90000 + 400 * Math.sin(i / 7) + i * 3);
  }
  const f = buildLiqField(bars, oi, LIQ_DEFAULTS)!;
  assert.ok(f.rows <= LIQ_DEFAULTS.maxRows, `${f.rows} rows`);
  // 0.08 × the median range of 300 is 24: the next round height is 25.
  assert.equal(f.step, 25);
  assert.ok(f.priceMin <= (60000 - 150) * 0.905);
  assert.ok(f.priceMin + f.rows * f.step >= (66000 + 150) * 1.095);
  assert.ok(f.max > 0);
  // A step that would need more rows than allowed is widened.
  const g = buildLiqField(bars, oi, { ...LIQ_DEFAULTS, step: 1, maxRows: 200 })!;
  assert.ok(g.rows <= 200, `${g.rows} rows`);
  // Whatever is alive lies on its own side of the last close: long liquidations under it, short ones over it.
  const lastClose = bars[bars.length - 1].close;
  for (let r = 0; r < f.rows; r++) {
    const mid = f.priceMin + (r + 0.5) * f.step;
    if (f.liveLong[r] > 0) assert.ok(mid < lastClose + f.step, `long heat at ${mid} over the close ${lastClose}`);
    if (f.liveShort[r] > 0) assert.ok(mid > lastClose - f.step, `short heat at ${mid} under the close ${lastClose}`);
  }
  // The books balance: what was opened is alive, liquidated or closed.
  const alive = [...f.liveLong].reduce((a, v) => a + v, 0) + [...f.liveShort].reduce((a, v) => a + v, 0);
  near(f.totals.opened, alive + f.totals.liquidated + f.totals.closed, 1e-9);
});

test('liqValueAt reads the bucket under a bar and a price, with a reach for a pointer that is a pixel off', () => {
  const bars = [bar(0, 100), bar(1, 100), bar(2, 100)];
  const f = buildLiqField(bars, [50, 60, 60], ONE)!;
  assert.deepEqual(liqValueAt(f, 1, 90.7), { usd: 500, price: 90.5, side: 'long' });
  assert.deepEqual(liqValueAt(f, 2, 109.2), { usd: 500, price: 109.5, side: 'short' });
  assert.equal(liqValueAt(f, 1, 93), null);
  assert.deepEqual(liqValueAt(f, 1, 92.4, 2), { usd: 500, price: 90.5, side: 'long' });
  assert.equal(liqValueAt(f, 0, 90.5), null); // before the field
  assert.equal(liqValueAt(f, 3, 90.5), null); // after it
});

test('liqClusters: the largest clusters alive after the last bar, each with its neighbours', () => {
  // Two bars open positions: 10 contracts at 100, then 30 at 100.6 (levels a bucket or two beside the first ones).
  const bars = [bar(0, 100), bar(1, 100), bar(2, 100.6), bar(3, 100.6)];
  const f = buildLiqField(bars, [50, 60, 90, 90], { ...ONE, step: 0.5 })!;
  const clusters = liqClusters(f, 5, 2);
  assert.equal(clusters.length, 2);
  // Longs: 500 at 90.5 and 1509 at 91.043, taken together; shorts: 500 at 109.5 and 1509 at 110.157.
  near(clusters[0].usd, 500 + 1509);
  near(clusters[1].usd, 500 + 1509);
  assert.deepEqual(clusters.map((c) => c.side).sort(), ['long', 'short']);
  const long = clusters.find((c) => c.side === 'long')!;
  assert.ok(long.price > 91 && long.price < 91.5, String(long.price));
  assert.equal(liqClusters(f, 1).length, 1);
  assert.equal(liqClusters(f, 0).length, 0);
  // Only clusters whose hottest bucket lies within 9.2 % of 100.6 (91.34 to 109.86): the shorts' bucket at 109.75 does, the longs' at 91.25 does not.
  assert.deepEqual(liqClusters(f, 5, 2, { price: 100.6, share: 0.092 }).map((c) => c.side), ['short']);
  assert.deepEqual(liqClusters(f, 5, 2, { price: 100.6, share: 0.2 }).length, 2);
});

test('the colour scale runs from dark purple to yellow, and sizes print the way Coinglass prints them', () => {
  assert.deepEqual(liqColor(0).slice(0, 3), [68, 1, 84]);
  assert.deepEqual(liqColor(0.5).slice(0, 3), [33, 145, 140]);
  assert.deepEqual(liqColor(1).slice(0, 3), [253, 231, 37]);
  assert.ok(liqColor(1)[3] > liqColor(0.1)[3]);
  assert.equal(liqLevel(25, 100), 0.5);
  assert.equal(liqLevel(0, 100), 0);
  assert.equal(liqLevel(500, 100), 1);
  assert.deepEqual([950, 12_400, 850_000, 12_400_000, 146_320_000, 1_250_000_000].map(formatUsdCompact), ['$950', '$12.4K', '$850K', '$12.4M', '$146M', '$1.25B']);
  assert.deepEqual([12 * 60_000, 200 * 60_000, 3 * H, 52 * H, 30 * 24 * H].map(formatSpan), ['12m', '3h 20m', '3h', '2d 4h', '30d']);
});

test('bands: only the levels still open, from the bar their run began on to the last, at the size they hold now', () => {
  // Bar 1 opens at 100 (long 90.5, short 109.5); bar 3 trades down through 90.5; bar 4 opens again at 95 (long 85.975 → row 85, short 104.025 → row 104).
  const bars = [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 95, { high: 100, low: 90 }), bar(4, 95), bar(5, 95)];
  const f = buildLiqField(bars, [50, 60, 60, 60, 70, 70], ONE)!;
  const b = liqBandField(f);
  // The swept long level is gone from every bar, also from those before the sweep.
  for (let i = 1; i <= 5; i++) assert.equal(cell(b, i, 90.5), 0);
  // The short level of bar 1 is open: drawn from bar 1 on at its size now.
  for (let i = 1; i <= 5; i++) near(cell(b, i, 109.5), 500);
  assert.equal(cell(b, 0, 109.5), 0);
  // The levels of bar 4 begin on bar 4.
  assert.equal(cell(b, 3, 104.5), 0);
  assert.ok(cell(b, 4, 104.5) > 0 && cell(b, 5, 104.5) > 0);
  near(b.max, Math.max(...[...f.liveLong, ...f.liveShort]));
  assert.equal(b.liveLong, f.liveLong);
});
