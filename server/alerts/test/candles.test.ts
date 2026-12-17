import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candleTicks, tickTime } from '../candles.ts';
import { bybitMarket, hyperliquidCoin } from '../feeds.ts';
import { readEnvValue } from '../telegram.ts';

const c = (t: number, o: number, h: number, l: number, cl: number) => ({ t, o, h, l, c: cl });

test('the first candle seen of a symbol gives only its close', () => {
  // Its high and low may be older than the alert.
  assert.deepEqual(candleTicks(undefined, c(60_000, 100, 120, 80, 105)), [105]);
});

test('an update gives the new extreme before the close: a wick between two messages is seen', () => {
  const prev = c(60_000, 100, 110, 95, 105);
  assert.deepEqual(candleTicks(prev, c(60_000, 100, 130, 95, 106)), [130, 106]);
  assert.deepEqual(candleTicks(prev, c(60_000, 100, 110, 70, 104)), [70, 104]);
  // Both moved: low first when the close went up, high first when it went down.
  assert.deepEqual(candleTicks(prev, c(60_000, 100, 130, 70, 108)), [70, 130, 108]);
  assert.deepEqual(candleTicks(prev, c(60_000, 100, 130, 70, 101)), [130, 70, 101]);
});

test('no new extreme: the close alone, also when it did not move', () => {
  const prev = c(60_000, 100, 110, 95, 105);
  assert.deepEqual(candleTicks(prev, c(60_000, 100, 110, 95, 107)), [107]);
  assert.deepEqual(candleTicks(prev, c(60_000, 100, 110, 95, 105)), [105]);
});

test('a newer candle gives open, extremes and close in the order of a bar', () => {
  const prev = c(60_000, 100, 110, 95, 105);
  assert.deepEqual(candleTicks(prev, c(120_000, 105.5, 109, 103, 108)), [105.5, 103, 109, 108]);
  assert.deepEqual(candleTicks(prev, c(120_000, 105.5, 109, 103, 104)), [105.5, 109, 103, 104]);
  // Prices repeated in a row are dropped: a flat candle is one price.
  assert.deepEqual(candleTicks(prev, c(120_000, 105, 105, 105, 105)), [105]);
  assert.deepEqual(candleTicks(prev, c(120_000, 105, 106, 105, 106)), [106]);
});

test('an older candle and a broken one give nothing', () => {
  const prev = c(120_000, 100, 110, 95, 105);
  assert.deepEqual(candleTicks(prev, c(60_000, 1, 2, 0.5, 1)), []);
  assert.deepEqual(candleTicks(prev, c(120_000, 100, NaN, 95, 105)), []);
});

test('a price is stamped inside its candle', () => {
  const candle = c(600_000, 1, 1, 1, 1);
  assert.equal(tickTime(candle, 630_000), 630_000);
  assert.equal(tickTime(candle, 660_250), 659_999); // the last update of a minute arrives after it ended
  assert.equal(tickTime(candle, 599_900), 600_000); // the box clock is a little behind
});

test('symbol ids become what each exchange calls the market', () => {
  assert.equal(hyperliquidCoin('HL:BTC'), 'BTC');
  assert.equal(hyperliquidCoin('HL:xyz:AAPL'), 'xyz:AAPL');
  assert.equal(hyperliquidCoin('HL:spot:@107'), '@107');
  assert.deepEqual(bybitMarket('BYBIT:BTCUSDT'), { category: 'spot', symbol: 'BTCUSDT' });
  assert.deepEqual(bybitMarket('BYBIT:BTCUSDT.P'), { category: 'linear', symbol: 'BTCUSDT' });
  assert.deepEqual(bybitMarket('BYBIT:BTCUSDC.P'), { category: 'linear', symbol: 'BTCPERP' });
});

test('the token line is read from an env file', () => {
  const text = '# comment\nOTHER=1\nTELEGRAM_BOT_TOKEN="123:abc"\nexport APCA_API_KEY_ID=key\nEMPTY=\n';
  assert.equal(readEnvValue(text, 'TELEGRAM_BOT_TOKEN'), '123:abc');
  assert.equal(readEnvValue(text, 'APCA_API_KEY_ID'), 'key');
  assert.equal(readEnvValue(text, 'EMPTY'), null);
  assert.equal(readEnvValue(text, 'MISSING'), null);
});
