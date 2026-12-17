import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  alertDescription,
  alertLink,
  alertSourceOf,
  alertTelegramText,
  barStartOf,
  newAlertState,
  onTick,
  onTime,
  parseAlertSpec,
  type AlertCondition,
  type AlertSpec,
  type AlertTrigger,
} from '../../../src/shared/alerts.ts';

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 17, 15, 0, 0); // a Tuesday, 15:00 UTC

function spec(condition: AlertCondition, value: number, trigger: AlertTrigger = 'once', extra: Partial<AlertSpec> = {}): AlertSpec {
  return {
    symbol: 'BTCUSDT',
    ticker: 'BTCUSDT',
    exchange: 'Binance',
    precision: 2,
    interval: '1m',
    condition,
    value,
    value2: null,
    trigger,
    expiresAt: null,
    name: '',
    message: '',
    chats: ['1234567890'],
    ...extra,
  };
}

/** Feeds prices one second apart from `start`; returns the indexes of the prices that fired. */
function run(s: AlertSpec, prices: number[], start = T0, stepMs = 1000): number[] {
  const state = newAlertState();
  const fired: number[] = [];
  prices.forEach((p, i) => {
    if (onTick(s, state, p, start + i * stepMs)) fired.push(i);
  });
  return fired;
}

test('crossing up: fires when the price goes from below the level to above it', () => {
  assert.deepEqual(run(spec('cross_up', 65000), [64990, 64995, 65001, 65010]), [2]);
});

test('crossing with a gap: the price never trades at the level and still crosses', () => {
  assert.deepEqual(run(spec('cross_up', 65000), [64000, 66000]), [1]);
  assert.deepEqual(run(spec('cross_down', 65000), [66000, 64000]), [1]);
  assert.deepEqual(run(spec('cross', 65000), [64000, 66000]), [1]);
  assert.deepEqual(run(spec('cross', 65000), [66000, 64000]), [1]);
});

test('the first price never fires a crossing, wherever it is', () => {
  assert.deepEqual(run(spec('cross_up', 65000), [66000]), []);
  assert.deepEqual(run(spec('cross', 65000), [66000, 66100, 66050]), []);
});

test('touching the level and turning back is no crossing', () => {
  assert.deepEqual(run(spec('cross_up', 65000), [64990, 65000, 64995]), []);
  assert.deepEqual(run(spec('cross', 65000), [64990, 65000, 64995]), []);
  // ...and going through after the touch is one, at the price that is past the level.
  assert.deepEqual(run(spec('cross_up', 65000), [64990, 65000, 65000, 65000.5]), [3]);
});

test('an alert made with the price on the level fires on the first move away from it', () => {
  assert.deepEqual(run(spec('cross_up', 65000), [65000, 65001]), [1]);
  assert.deepEqual(run(spec('cross_down', 65000), [65000, 64999]), [1]);
  assert.deepEqual(run(spec('cross_up', 65000), [65000, 64999]), []);
});

test('crossing up does not fire on the way down, crossing down not on the way up', () => {
  assert.deepEqual(run(spec('cross_up', 65000), [65100, 64900]), []);
  assert.deepEqual(run(spec('cross_down', 65000), [64900, 65100]), []);
});

test('crossing (either way), every time: each crossing counts, at most once a minute', () => {
  const s = spec('cross', 100, 'every_time');
  // Up at 1 s, down at 2 s (inside the minute: not sent), up again after 61 s.
  const state = newAlertState();
  const at = (sec: number, p: number) => !!onTick(s, state, p, T0 + sec * 1000);
  assert.equal(at(0, 99), false);
  assert.equal(at(1, 101), true);
  assert.equal(at(2, 99), false);
  assert.equal(at(30, 101), false);
  assert.equal(at(50, 99), false);
  assert.equal(at(62, 101), true);
});

test('greater than / less than: true at once when the price is already there', () => {
  assert.deepEqual(run(spec('greater', 100), [101]), [0]);
  assert.deepEqual(run(spec('less', 100), [99]), [0]);
  assert.deepEqual(run(spec('greater', 100), [100, 99, 100.01]), [2]);
  assert.deepEqual(run(spec('less', 100), [100, 101, 99.99]), [2]);
});

test('every time: once per minute while the condition remains met', () => {
  // A price every 10 s for 3 minutes, always above.
  const prices = Array.from({ length: 19 }, () => 101);
  assert.deepEqual(run(spec('greater', 100, 'every_time'), prices, T0, 10_000), [0, 6, 12, 18]);
});

test('once per bar: the first time in each bar of the alert interval', () => {
  const s = spec('cross_up', 100, 'bar', { interval: '5m' });
  const state = newAlertState();
  const at = (min: number, p: number) => !!onTick(s, state, p, T0 + min * MIN);
  assert.equal(at(0, 99), false);
  assert.equal(at(1, 101), true); // first crossing of the 15:00 bar
  assert.equal(at(2, 99), false);
  assert.equal(at(3, 101), false); // second crossing, same bar
  assert.equal(at(4, 99), false);
  assert.equal(at(5, 101), true); // 15:05 bar
  assert.equal(at(9.9, 99), false);
  assert.equal(at(9.95, 102), false);
  assert.equal(at(10, 99), false);
  assert.equal(at(10.5, 103), true); // 15:10 bar
});

test('once per bar with a state condition: again in every bar while it holds', () => {
  const prices = Array.from({ length: 13 }, () => 101);
  assert.deepEqual(run(spec('greater', 100, 'bar', { interval: '1m' }), prices, T0, 15_000), [0, 4, 8, 12]);
});

test('once per bar close: a wick through the level inside the bar does not fire, a close beyond it does', () => {
  const s = spec('cross_up', 100, 'bar_close', { interval: '1m' });
  const state = newAlertState();
  const at = (sec: number, p: number) => onTick(s, state, p, T0 + sec * 1000);
  assert.equal(at(0, 99), null);
  assert.equal(at(10, 105), null); // wick
  assert.equal(at(50, 98), null); // the 15:00 bar will close at 98
  assert.equal(at(61, 101), null); // first price of 15:01 closes 15:00 at 98: below, nothing
  assert.equal(at(110, 102), null);
  const fire = at(125, 103); // first price of 15:02 closes 15:01 at 102: crossed up over closes
  assert.deepEqual(fire, { price: 102, time: T0 + 125_000 });
  assert.equal(at(185, 104), null); // 15:02 closed at 103: still above, no new crossing
});

test('once per bar close: the clock closes a bar no price came after', () => {
  const s = spec('greater', 100, 'bar_close', { interval: '1m' });
  const state = newAlertState();
  assert.equal(onTick(s, state, 101, T0 + 5000), null);
  assert.equal(onTime(s, state, T0 + 59_000), null); // bar still open
  assert.equal(onTime(s, state, T0 + 61_000), null); // inside the grace: a late price may still come
  assert.deepEqual(onTime(s, state, T0 + 63_000), { price: 101, time: T0 + 63_000 });
  assert.equal(onTime(s, state, T0 + 64_000), null); // closed once
  // No price in 15:01 either: it closes flat at 101 and the condition is met again.
  assert.deepEqual(onTime(s, state, T0 + 123_000), { price: 101, time: T0 + 123_000 });
  // A price in the new bar does not close it a second time.
  assert.equal(onTick(s, state, 102, T0 + 124_000), null);
});

test('once per bar close: the clock does nothing for the other triggers', () => {
  const s = spec('greater', 100, 'bar');
  const state = newAlertState();
  onTick(s, state, 101, T0);
  assert.equal(onTime(s, state, T0 + 10 * MIN), null);
});

test('channels: entering, exiting, inside, outside', () => {
  const ch = (c: AlertCondition, t: AlertTrigger = 'once') => spec(c, 110, t, { value2: 100 });
  assert.deepEqual(run(ch('enter_channel'), [95, 99, 100, 105]), [2]); // the bounds are part of the channel
  assert.deepEqual(run(ch('enter_channel'), [105, 106]), []); // started inside: no entering
  assert.deepEqual(run(ch('enter_channel'), [120, 90, 105]), [2]); // jumping over it is not entering
  assert.deepEqual(run(ch('exit_channel'), [105, 110, 111]), [2]);
  assert.deepEqual(run(ch('exit_channel'), [95, 96]), []);
  assert.deepEqual(run(ch('inside_channel'), [95, 105]), [1]);
  assert.deepEqual(run(ch('inside_channel'), [105]), [0]);
  assert.deepEqual(run(ch('outside_channel'), [105, 111]), [1]);
  // The bounds may come in either order.
  assert.deepEqual(run(spec('inside_channel', 100, 'once', { value2: 110 }), [105]), [0]);
});

test('bad prices are ignored', () => {
  assert.deepEqual(run(spec('less', 100), [NaN, 0, -5, Infinity]), []);
});

test('bars open on the UTC clock: minutes, hours, days, Monday weeks, calendar months', () => {
  const t = Date.UTC(2026, 10, 17, 15, 42, 31); // Tue 17 Nov 2026
  assert.equal(barStartOf('1m', t), Date.UTC(2026, 10, 17, 15, 42));
  assert.equal(barStartOf('15m', t), Date.UTC(2026, 10, 17, 15, 30));
  assert.equal(barStartOf('4h', t), Date.UTC(2026, 10, 17, 12));
  assert.equal(barStartOf('1d', t), Date.UTC(2026, 10, 17));
  assert.equal(barStartOf('1w', t), Date.UTC(2026, 10, 16)); // Monday
  assert.equal(barStartOf('1M', t), Date.UTC(2026, 10, 1));
  assert.equal(barStartOf('3M', t), Date.UTC(2026, 9, 1)); // quarters start in Jan, Apr, Jul, Oct
  assert.equal(barStartOf('nonsense', t), Date.UTC(2026, 10, 17, 15, 42));
});

test('the Telegram message is the brief\'s line, with name, message and link around it', () => {
  const fire = { price: 65012.4, time: Date.UTC(2026, 10, 17, 15, 42, 9) };
  const s = spec('cross_up', 65000);
  assert.equal(alertTelegramText(s, fire, null), '🔔 BTCUSDT (Binance) crossing up 65,000 — now 65,012.4 · 15:42 UTC');
  assert.equal(
    alertTelegramText({ ...s, name: 'OpenView alert test', message: 'range high' }, fire, 'http://192.168.1.100:3000/'),
    'OpenView alert test\n🔔 BTCUSDT (Binance) crossing up 65,000 — now 65,012.4 · 15:42 UTC\nrange high\nhttp://192.168.1.100:3000/?symbol=BTCUSDT'
  );
  const hype = spec('inside_channel', 42.5, 'once', { symbol: 'HL:spot:@107', ticker: 'HYPEUSDC', exchange: 'Hyperliquid', precision: 3, value2: 40 });
  assert.equal(alertTelegramText(hype, { price: 41.2345, time: fire.time }, null), '🔔 HYPEUSDC (Hyperliquid) inside channel 40 – 42.5 — now 41.235 · 15:42 UTC');
  assert.equal(alertLink('http://192.168.1.100:3000', 'HL:spot:@107'), 'http://192.168.1.100:3000/?symbol=HL%3Aspot%3A%40107');
  assert.equal(alertDescription(s), 'BTCUSDT Crossing Up 65,000');
  // A small price keeps its digits.
  assert.match(alertTelegramText(spec('less', 0.00001234, 'once', { precision: null }), { price: 0.0000123, time: fire.time }, null), /less than 0\.00001234 — now 0\.0000123 ·/);
});

test('a symbol id names its source', () => {
  assert.equal(alertSourceOf('BTCUSDT'), 'binance');
  assert.equal(alertSourceOf('HL:BTC'), 'hyperliquid');
  assert.equal(alertSourceOf('HL:spot:@107'), 'hyperliquid');
  assert.equal(alertSourceOf('BYBIT:BTCUSDT.P'), 'bybit');
  assert.equal(alertSourceOf('OKX:BTC-USDT-SWAP'), 'okx');
  assert.equal(alertSourceOf('DEX:solana:Bzc9NZfMqkXR6fz1DBph7BDf9BroyEf6pnzESP7v5iiw'), 'dex');
  assert.equal(alertSourceOf('ALPACA:AAPL'), 'alpaca');
});

test('what a client sends is checked', () => {
  const now = T0;
  const base = { symbol: 'BTCUSDT', condition: 'cross', value: 65000, trigger: 'once', interval: '1h', chats: ['1234567890', -100123, '@mychannel'] };
  const ok = parseAlertSpec(base, now);
  assert.ok(ok.ok);
  assert.deepEqual(ok.spec.chats, ['1234567890', '-100123', '@mychannel']);
  assert.equal(ok.spec.ticker, 'BTCUSDT');
  assert.equal(ok.spec.expiresAt, null);
  const err = (patch: object) => {
    const r = parseAlertSpec({ ...base, ...patch }, now);
    return r.ok ? null : r.error;
  };
  assert.match(err({ symbol: '' })!, /invalid symbol/);
  assert.match(err({ condition: 'moving_up' })!, /condition/);
  assert.match(err({ value: 0 })!, /above zero/);
  assert.match(err({ value: '65000' })!, /above zero/);
  assert.match(err({ trigger: 'hourly' })!, /trigger/);
  assert.match(err({ expiresAt: now - 1 })!, /already passed/);
  assert.match(err({ chats: ['12; rm -rf'] })!, /chat ids/);
  assert.match(err({ chats: Array.from({ length: 11 }, (_, i) => String(i + 1)) })!, /up to 10/);
  assert.match(err({ name: 'x'.repeat(65) })!, /longer than 64/);
  assert.match(err({ condition: 'inside_channel' })!, /upper and a lower bound/);
  assert.match(err({ condition: 'inside_channel', value: 100, value2: 110 })!, /Upper bound price value must be greater/);
  assert.equal(err({ condition: 'inside_channel', value: 110, value2: 100, expiresAt: now + 1000 }), null);
  // Repeated chats are kept once.
  const dup = parseAlertSpec({ ...base, chats: ['5', '5', 5] }, now);
  assert.ok(dup.ok && dup.spec.chats.length === 1);
});