import { test } from 'node:test';
import assert from 'node:assert/strict';
import { study } from '../../scripts/study-oracles.ts';
import { heikinAshi, type OHLCV } from '../../src/lib/ta.ts';
import * as ta from '../../src/lib/ta.ts';

function candle(i: number, version = 0) {
  const close = i < 12 ? 2 : Math.round(5 * Math.sin(i / 3)) + version;
  return { timestamp: i * 3600000, open: close - 1, high: close + 2, low: close - 2, close, volume: i };
}

for (const [type, overrides] of [
  ['RSI', {}], ['RSI', { source: 'hlcc4', length: 1 }],
  ['MACD', {}], ['MACD', { oscType: 'SMA', sigType: 'SMA', fast: 7, slow: 2, source: 'hl2' }],
  ['MACD', { sigType: 'SMA', signal: 1 }], ['MACD', { oscType: 'SMA', source: 'ohlc4' }],
  ['FRACTALS', {}], ['FRACTALS', { n: 7 }],
] as const) {
  test(`${type} ${JSON.stringify(overrides)} matches batch on every replacement, skipped tick, append and reset`, async () => {
    const { inputs, batch } = study(type, overrides);
    const { incrementalStudy } = await import('../../src/lib/incremental.ts');
    const bars: OHLCV[] = [];
    let stream = incrementalStudy(type, inputs, bars);
    assert.ok(stream);
    for (let i = 0; i < 100; i++) {
      bars.push(candle(i));
      for (const version of [0, 3, -3, 0]) {
        bars[i] = candle(i, version);
        if (i === 34 && !version) bars[i].close = NaN;
        stream.update(bars);
        assert.deepEqual(stream.result, batch(bars), `${i}:${version}`);
      }
      // An append can beat the pending 250ms refresh of the previous close.
      bars[i] = candle(i, i % 4);
    }
    for (const history of [[candle(-1), ...bars], bars.slice(0, 33), bars.slice(0, 1)]) {
      stream = incrementalStudy(type, inputs, history)!;
      assert.deepEqual(stream.result, batch(history));
      history.push(candle(101));
      stream.update(history);
      assert.deepEqual(stream.result, batch(history));
    }
  });
}

test('Heikin Ashi changes only the forming candle and seeds from the previous closed one', () => {
  assert.ok('updateHeikin' in ta);
  const bars: OHLCV[] = [];
  const view: OHLCV[] = [];
  for (let i = 0; i < 100; i++) {
    for (const version of [2, -2, 0]) {
      bars[i] = candle(i, version);
      ta.updateHeikin(view, bars[i], i);
      assert.deepEqual(view, heikinAshi(bars));
    }
  }
});
