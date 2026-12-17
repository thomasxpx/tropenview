/** Alerts on a spread: the legs' prices become the spread's value, and the spec of such an alert. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newAlertState, onTick, parseAlertSpec } from '../../../src/shared/alerts.ts';
import { SpreadRouter } from '../spreads.ts';

function router(live: Record<string, boolean> = {}) {
  const ticks: Array<[string, number, number]> = [];
  const last = new Map<string, { price: number; time: number }>();
  const r = new SpreadRouter((symbol, price, time) => ticks.push([symbol, price, time]), {
    last: (s) => last.get(s) ?? null,
    live: (s) => live[s] ?? true,
    unavailable: (s) => (s.startsWith('ALPACA:') ? 'Alpaca stocks need API keys on the box.' : null),
  });
  /** What a feed does: remember the price, then report it. */
  const feed = (symbol: string, price: number, time: number) => {
    last.set(symbol, { price, time });
    r.tick(symbol, price, time);
  };
  return { r, ticks, feed, last };
}

test('the feeds are asked for the legs; a leg is not reported as a symbol of its own', () => {
  const { r, ticks, feed } = router();
  const plain = r.set(['=XMRUSDT/HL:ZEC', 'BTCUSDT']);
  assert.deepEqual(plain.sort(), ['BTCUSDT', 'HL:ZEC', 'XMRUSDT']);
  feed('XMRUSDT', 300, 1000);
  assert.deepEqual(ticks, [], 'one leg alone gives no value');
  feed('HL:ZEC', 600, 2000);
  assert.deepEqual(ticks, [['=XMRUSDT/HL:ZEC', 0.5, 2000]]);
  feed('XMRUSDT', 330, 3000);
  assert.deepEqual(ticks[1], ['=XMRUSDT/HL:ZEC', 0.55, 3000]);
  feed('BTCUSDT', 65000, 4000);
  assert.deepEqual(ticks[2], ['BTCUSDT', 65000, 4000]);
  assert.equal(ticks.length, 3);
});

test('a symbol that is an alert of its own and a leg gets both', () => {
  const { r, ticks, feed } = router();
  assert.deepEqual(r.set(['=(BTCUSDT+ETHUSDT)/2', 'BTCUSDT', '=BTCUSDT-ETHUSDT']).sort(), ['BTCUSDT', 'ETHUSDT']);
  feed('ETHUSDT', 2000, 1);
  feed('BTCUSDT', 60000, 2);
  assert.deepEqual(ticks, [
    ['BTCUSDT', 60000, 2],
    ['=(BTCUSDT+ETHUSDT)/2', 31000, 2],
    ['=BTCUSDT-ETHUSDT', 58000, 2],
  ]);
});

test('a leg whose feed is down holds the spread back; last, live and unavailable follow the legs', () => {
  const live: Record<string, boolean> = { 'HL:ZEC': false };
  const { r, ticks, feed } = router(live);
  r.set(['=XMRUSDT/HL:ZEC']);
  feed('HL:ZEC', 600, 1000);
  feed('XMRUSDT', 300, 2000);
  assert.deepEqual(ticks, [['=XMRUSDT/HL:ZEC', 0.5, 1000]].slice(1), 'no value while the other leg is not followed');
  assert.equal(r.live('=XMRUSDT/HL:ZEC'), false);
  live['HL:ZEC'] = true;
  feed('XMRUSDT', 330, 3000);
  assert.deepEqual(ticks, [['=XMRUSDT/HL:ZEC', 0.55, 3000]]);
  assert.equal(r.live('=XMRUSDT/HL:ZEC'), true);
  assert.deepEqual(r.last('=XMRUSDT/HL:ZEC'), { price: 0.55, time: 3000 });
  assert.equal(r.unavailable('=XMRUSDT/HL:ZEC'), null);
  assert.match(r.unavailable('=ALPACA:AAPL/BTCUSDT') ?? '', /Alpaca/);
  assert.match(r.unavailable('=A//B') ?? '', /invalid symbol/);
  assert.equal(r.last('=A//B'), null);
});

test('a division by zero is no value', () => {
  const { r, ticks, feed } = router();
  r.set(['=A/B']);
  feed('A', 5, 1);
  feed('B', 0, 2);
  assert.deepEqual(ticks, []);
});

const spec = (over: Record<string, unknown>) => parseAlertSpec({ symbol: '=BTCUSDT-ETHUSDT', condition: 'greater', value: 1, chats: ['0'], ...over }, 0);

test('the spec of a spread alert: any number is a level, the expression has to parse', () => {
  const zero = spec({ value: 0 });
  assert.ok(zero.ok);
  const below = spec({ value: -250.5, condition: 'cross' });
  assert.ok(below.ok && below.spec.value === -250.5);
  const channel = spec({ condition: 'inside_channel', value: 10, value2: -10 });
  assert.ok(channel.ok && channel.spec.value2 === -10);
  const bad = spec({ symbol: '=BTCUSDT//ETHUSDT' });
  assert.ok(!bad.ok && /invalid symbol/.test(bad.error));
  const plain = parseAlertSpec({ symbol: 'BTCUSDT', condition: 'greater', value: 0, chats: ['0'] }, 0);
  assert.ok(!plain.ok && /above zero/.test(plain.error), 'a price level stays above zero');
});

test('a spread alert fires on a value below zero; a price alert ignores such a tick', () => {
  const made = spec({ condition: 'less', value: -5, trigger: 'once' });
  assert.ok(made.ok);
  const state = newAlertState();
  assert.equal(onTick(made.spec, state, -3, 1000), null);
  const fire = onTick(made.spec, state, -6, 2000);
  assert.ok(fire && fire.price === -6);
  const plain = parseAlertSpec({ symbol: 'BTCUSDT', condition: 'less', value: 5, trigger: 'once', chats: ['0'] }, 0);
  assert.ok(plain.ok);
  assert.equal(onTick(plain.spec, newAlertState(), -6, 2000), null);
});
