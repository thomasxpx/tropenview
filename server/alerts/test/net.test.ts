import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NetBusyError, netEvents, netRequest, netStatus } from '../../../src/services/net.ts';

test('a background request never waits for a spent budget: it is refused at once, nothing is sent and nothing is announced', async () => {
  const realFetch = globalThis.fetch;
  const realNotify = netEvents.notify;
  const sent: string[] = [];
  const said: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    sent.push(String(input));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  netEvents.notify = (message) => said.push(message);
  try {
    // One request takes the whole minute of the host (600 weight on Binance).
    await netRequest('binance', 'https://venue.test/first', undefined, { weight: 600, background: true });
    assert.equal(netStatus().binance.used, 600);
    const before = Date.now();
    await assert.rejects(netRequest('binance', 'https://venue.test/second', undefined, { background: true }), (err: unknown) => {
      assert.ok(err instanceof NetBusyError);
      assert.equal(err.host, 'binance');
      // There is room again when the first request leaves the minute.
      assert.ok(err.until > before + 55_000 && err.until < before + 65_000, `until ${err.until - before} ms from now`);
      return true;
    });
    assert.ok(Date.now() - before < 1500, 'refused without waiting');
    assert.deepEqual(sent, ['https://venue.test/first']);
    assert.deepEqual(said, []);
    // Another host has its own minute.
    await netRequest('bybit', 'https://venue.test/other', undefined, { background: true });
    assert.equal(sent.length, 2);
  } finally {
    globalThis.fetch = realFetch;
    netEvents.notify = realNotify;
  }
});
