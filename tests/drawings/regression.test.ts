import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { REGRESSION_SOURCES, regressionTrend } from '../../src/chart/drawings/tools/regressionMath.ts';

/**
 * TradingView's own answers: its RegressionTrend study on BINANCE:BTCUSDT, asked on its data socket with
 * ref/tv/code/tools/21_regression_trend_probe.mjs (the bars are the ones that socket sent).
 */
interface Fixture {
  inputs: Record<string, number | string | boolean>;
  answer: { baseLine: { startPrice: number; endPrice: number }; upLine: { startPrice: number; endPrice: number }; downLine: { startPrice: number; endPrice: number }; pearsons: number };
  bars: number[][];
}

const fixtures = JSON.parse(readFileSync(new URL('./regression-tv.json', import.meta.url), 'utf8')) as Fixture[];

const close = (got: number, want: number, what: string): void => {
  assert.ok(Math.abs(got - want) <= Math.abs(want) * 1e-11, `${what}: ${got}, TradingView ${want}`);
};

test('regression trend: the lines and Pearson\'s R of TradingView\'s study', () => {
  assert.equal(fixtures.length, 2);
  for (const f of fixtures) {
    const lines = regressionTrend(
      f.bars.map(([, open, high, low, close]) => ({ open, high, low, close })),
      {
        upper: f.inputs['upper diviation'] as number,
        lower: f.inputs['lower diviation'] as number,
        useUpper: f.inputs['use upper diviation'] as boolean,
        useLower: f.inputs['use lower diviation'] as boolean,
        source: REGRESSION_SOURCES.indexOf(f.inputs.source as (typeof REGRESSION_SOURCES)[number]),
      }
    );
    assert.ok(lines);
    close(lines.base[0], f.answer.baseLine.startPrice, 'base start');
    close(lines.base[1], f.answer.baseLine.endPrice, 'base end');
    close(lines.up[0], f.answer.upLine.startPrice, 'up start');
    close(lines.up[1], f.answer.upLine.endPrice, 'up end');
    close(lines.down[0], f.answer.downLine.startPrice, 'down start');
    close(lines.down[1], f.answer.downLine.endPrice, 'down end');
    close(lines.pearsons, f.answer.pearsons, "Pearson's R");
  }
});

test('regression trend: the second fixture has the deviations switched off and the lines go through the furthest high and low', () => {
  const f = fixtures[1];
  assert.equal(f.inputs['use upper diviation'], false);
  assert.equal(f.inputs['use lower diviation'], false);
  // A line through a low of the range: TradingView's lower line starts on a round price of the bars.
  assert.equal(f.answer.downLine.startPrice, 63336);
});

test('regression trend: fewer than two bars give no lines, a flat series gives R 0', () => {
  const inputs = { upper: 2, lower: -2, useUpper: true, useLower: true, source: 3 };
  assert.equal(regressionTrend([{ open: 1, high: 1, low: 1, close: 1 }], inputs), null);
  const flat = regressionTrend(Array.from({ length: 5 }, () => ({ open: 3, high: 3, low: 3, close: 3 })), inputs);
  assert.ok(flat);
  assert.equal(flat.pearsons, 0);
  assert.deepEqual(flat.base, [3, 3]);
});
