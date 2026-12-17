import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candleWidth, forecastStatus, ghostBar, patternEnds, shownPattern, timeSpan } from '../../src/chart/drawings/tools/projectionMath.ts';
import type { PBar } from '../../src/chart/drawings/tools/projectionMath.ts';

test('time span as TradingView prints it: days, hours, minutes, seconds, zero parts left out', () => {
  assert.equal(timeSpan(0), '');
  assert.equal(timeSpan(45), '45s');
  assert.equal(timeSpan(900), '15m');
  assert.equal(timeSpan(3600), '1h');
  assert.equal(timeSpan(86400 * 2 + 3600 * 4 + 60 * 30), '2d 4h 30m');
  assert.equal(timeSpan(86400), '1d');
  assert.equal(timeSpan(-5400), '-1h 30m');
});

test('a forecast is judged on the bar of its target alone', () => {
  const bars = [{ high: 10, low: 8 }, { high: 12, low: 9 }, { high: 11, low: 10 }];
  // Up: reached on its bar.
  assert.equal(forecastStatus(bars, 1, 12, true), 1);
  // Up: not reached on its bar, though a later bar is not asked.
  assert.equal(forecastStatus(bars, 0, 11, true), 2);
  // Down: the low got there.
  assert.equal(forecastStatus(bars, 1, 9, false), 1);
  assert.equal(forecastStatus(bars, 1, 8.5, false), 2);
  // On the last bar it still waits; beyond the bars as well.
  assert.equal(forecastStatus(bars, 2, 20, true), 0);
  assert.equal(forecastStatus(bars, 5, 20, true), 0);
  assert.equal(forecastStatus(bars, 2, 10.5, true), 1);
});

const PATTERN: PBar[] = [
  [10, 14, 9, 12],
  [12, 13, 8, 9],
  [9, 16, 9, 15],
];

test('bars pattern: the prices its two points stand for, by mode', () => {
  // HL bars: the first bar's high, the last bar's low.
  assert.deepEqual(patternEnds(PATTERN, 0, false), [14, 9]);
  // Line - close, OC bars, Line - open, high, low, HL/2.
  assert.deepEqual(patternEnds(PATTERN, 1, false), [12, 15]);
  assert.deepEqual(patternEnds(PATTERN, 2, false), [10, 15]);
  assert.deepEqual(patternEnds(PATTERN, 3, false), [10, 9]);
  assert.deepEqual(patternEnds(PATTERN, 4, false), [14, 16]);
  assert.deepEqual(patternEnds(PATTERN, 5, false), [9, 9]);
  assert.deepEqual(patternEnds(PATTERN, 6, false), [11.5, 12.5]);
  // Flipped: the tables change places (the first bar's low, the last bar's high).
  assert.deepEqual(patternEnds(PATTERN, 0, true), [9, 16]);
});

test('bars pattern: mirrored turns the prices around the middle of the range, flipped reverses the bars', () => {
  // The range is 8 to 16, its middle 12.
  assert.deepEqual(shownPattern(PATTERN, true, false), [
    [14, 10, 15, 12],
    [12, 11, 16, 15],
    [15, 8, 15, 9],
  ]);
  assert.deepEqual(shownPattern(PATTERN, false, true), [PATTERN[2], PATTERN[1], PATTERN[0]]);
  assert.deepEqual(shownPattern(PATTERN, false, false), PATTERN);
  // Twice mirrored is the pattern again.
  assert.deepEqual(shownPattern(shownPattern(PATTERN, true, false), true, false), PATTERN);
});

test('ghost feed: a bar is the same on every paint, within the height and variance asked for', () => {
  const averageHL = 2000;
  const variance = 50;
  const base = 100;
  let sum = 0;
  for (let i = 0; i < 500; i++) {
    const bar = ghostBar(12345, 0, i, averageHL, variance, base);
    assert.deepEqual(ghostBar(12345, 0, i, averageHL, variance, base), bar);
    const range = (bar.h - bar.l) * base;
    // The range is the average give or take a quarter of it (variance 50%: 1 + (0.5 - r) * 0.5).
    assert.ok(range >= averageHL * 0.75 - 1e-6 && range <= averageHL * 1.25 + 1e-6, `range ${range}`);
    assert.ok(bar.o >= bar.l - 1e-9 && bar.o <= bar.h + 1e-9 && bar.c >= bar.l - 1e-9 && bar.c <= bar.h + 1e-9, 'open and close inside the bar');
    // Its middle is within half the average of the line (1 - 2r times the variance).
    const centre = ((bar.h + bar.l) / 2) * base;
    assert.ok(Math.abs(centre) <= averageHL * 0.5 + 1e-6, `centre ${centre}`);
    sum += range;
  }
  assert.ok(Math.abs(sum / 500 - averageHL) < averageHL * 0.03, `mean range ${sum / 500}`);
  // Another seed, segment or place gives another bar.
  assert.notDeepEqual(ghostBar(12345, 0, 1, averageHL, variance, base), ghostBar(12346, 0, 1, averageHL, variance, base));
  assert.notDeepEqual(ghostBar(12345, 0, 1, averageHL, variance, base), ghostBar(12345, 1, 1, averageHL, variance, base));
});

test("candle body width as TradingView's alignedCandlestickWidth", () => {
  assert.equal(candleWidth(1), 1);
  assert.equal(candleWidth(3), 3);
  assert.equal(candleWidth(4), 3);
  assert.equal(candleWidth(6), 5);
  assert.equal(candleWidth(10), 8);
  assert.equal(candleWidth(20), 16);
});
