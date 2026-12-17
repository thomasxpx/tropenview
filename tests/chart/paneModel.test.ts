import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAIN_PANE_MIN_SHARE, paneFactors, paneShares, pinsAfterDrag, pinsFromFactors } from '../../src/chart/paneModel.ts';

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);
const nearAll = (a: number[], b: number[], eps = 1e-9) => {
  assert.equal(a.length, b.length);
  a.forEach((value, i) => near(value, b[i], eps));
};
const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);

test("with no pane resized the heights are TradingView's: factor 1000 per indicator pane, 2000 for the price pane", () => {
  assert.deepEqual(paneShares([]), [1]);
  nearAll(paneShares([undefined]), [2 / 3, 1 / 3]);
  nearAll(paneShares([undefined, undefined]), [0.5, 0.25, 0.25]);
  nearAll(paneFactors([undefined, undefined, undefined]), [2000, 1000, 1000, 1000]);
  // Seven indicator panes leave the price pane 2/9, under the minimum it has beside pinned panes: TradingView's still.
  nearAll(paneFactors(Array.from({ length: 7 }, () => undefined)), [2000, 1000, 1000, 1000, 1000, 1000, 1000, 1000]);
});

test('a resized pane keeps its share when a pane is added and when it is removed: the room comes from the price pane', () => {
  const alone = paneShares([0.2]);
  nearAll(alone, [0.8, 0.2]);
  const withSecond = paneShares([0.2, undefined]);
  // The new pane has TradingView's share of a chart with two indicator panes, a quarter.
  nearAll(withSecond, [0.55, 0.2, 0.25]);
  const withThird = paneShares([0.2, undefined, undefined]);
  nearAll(withThird, [0.4, 0.2, 0.2, 0.2]);
  nearAll(paneShares([0.2]), alone);
  // Its place among the panes does not matter.
  nearAll(paneShares([undefined, 0.2]), [0.55, 0.25, 0.2]);
});

test('the price pane gives room down to its minimum; from there every pane gives in proportion', () => {
  // Half the chart pinned: a second pane would leave the price pane a quarter.
  const squeezed = paneShares([0.5, undefined]);
  near(total(squeezed), 1);
  const scale = 1 / (MAIN_PANE_MIN_SHARE + 0.5 + 0.25);
  nearAll(squeezed, [MAIN_PANE_MIN_SHARE * scale, 0.5 * scale, 0.25 * scale]);
  // Exactly at the minimum nothing is scaled.
  nearAll(paneShares([0.45, undefined]), [0.3, 0.45, 0.25]);
  // Removing the pane gives the pinned one its share back.
  nearAll(paneShares([0.5]), [0.5, 0.5]);
});

test('a price pane the user dragged under the minimum stays there: the minimum is never more than the pins leave', () => {
  nearAll(paneShares([0.5, 0.4]), [0.1, 0.5, 0.4]);
  // A pane added then finds no room in the price pane: all give in proportion.
  const added = paneShares([0.5, 0.4, undefined]);
  near(total(added), 1);
  const scale = 1 / (0.1 + 0.9 + 0.2);
  nearAll(added, [0.1 * scale, 0.5 * scale, 0.4 * scale, 0.2 * scale]);
});

test('shares that add up to the whole chart or more (never from a drag) still leave every pane a height', () => {
  const shares = paneShares([0.7, 0.6]);
  near(total(shares), 1);
  assert.ok(shares.every((share) => share > 0), JSON.stringify(shares));
});

test('a drag pins the indicator panes beside its separator at the share they have now', () => {
  // RSI and MACD, never resized; the line between the price pane and RSI goes down: RSI gives 300 of its 1000.
  const pins = pinsAfterDrag([2000, 1000, 1000], [2300, 700, 1000], [undefined, undefined]);
  near(pins[0] as number, 0.175);
  assert.equal(pins[1], undefined);
  nearAll(paneFactors(pins), [2300, 700, 1000]);
  // The line between RSI and MACD pins both.
  const both = pinsAfterDrag([2300, 700, 1000], [2300, 900, 800], pins);
  nearAll(both as number[], [0.225, 0.2]);
  nearAll(paneFactors(both), [2300, 900, 800]);
});

test('a drag that leaves the price pane under its minimum pins every indicator pane as it stands', () => {
  // The price pane is dragged to an eighth; the MACD pane was not part of the drag and is pinned all the same.
  const pins = pinsAfterDrag([2000, 1000, 1000], [500, 2500, 1000], [undefined, undefined]);
  nearAll(pins as number[], [0.625, 0.25]);
  nearAll(paneFactors(pins), [500, 2500, 1000]);
});

test('a drag between panes that were sharing a squeeze leaves the heights on screen', () => {
  const before = paneFactors([0.5, undefined]);
  // The price pane takes 200 from the pinned pane.
  const after = [before[0] + 200, before[1] - 200, before[2]];
  const pins = pinsAfterDrag(before, after, [0.5, undefined]);
  nearAll(paneFactors(pins), after, 1e-6);
});

test('factors saved before the pins become pins that leave the chart as it looks', () => {
  assert.deepEqual(pinsFromFactors(undefined, [undefined, undefined]), [undefined, undefined]);
  // Example chart: main pane 3749, two indicator panes dragged to 490 and 403.
  const pins = pinsFromFactors(3749.1355863004405, [490.2288455820967, 403.44466801855083]);
  const sum = 3749.1355863004405 + 490.2288455820967 + 403.44466801855083;
  nearAll(paneShares(pins), [3749.1355863004405 / sum, 490.2288455820967 / sum, 403.44466801855083 / sum]);
  // A pane added after the last drag had no factor of its own: 1000, pinned with the others.
  nearAll(paneShares(pinsFromFactors(2400, [600, undefined])), [0.6, 0.15, 0.25]);
  nearAll(paneShares(pinsFromFactors(undefined, [500])), [0.8, 0.2]);
});