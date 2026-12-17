import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AlertDelivery } from '../../../src/shared/alerts.ts';
import { Telegram } from '../telegram.ts';

const TOKEN = '123456:SECRET-token';

/** A Bot API stand-in on a clock that only moves when the queue sleeps. */
function rig(answers: Array<{ status: number; body: unknown } | Error>, options: { dryRunChats?: string[]; token?: string | null; maxAttempts?: number } = {}) {
  let clock = 1_000_000;
  const calls: Array<{ at: number; url: string; body: any }> = [];
  const logs: string[] = [];
  const fetchImpl = (async (url: string, init: { body: string }) => {
    calls.push({ at: clock, url: String(url), body: JSON.parse(init.body) });
    const next = answers.shift() ?? { status: 200, body: { ok: true, result: { message_id: 1000 + calls.length } } };
    if (next instanceof Error) throw next;
    return { status: next.status, json: async () => next.body };
  }) as unknown as typeof fetch;
  const telegram = new Telegram({
    token: options.token === undefined ? TOKEN : options.token,
    dryRunChats: options.dryRunChats ?? [],
    log: (line) => logs.push(line),
    fetchImpl,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    maxAttempts: options.maxAttempts,
  });
  const send = (chatId: string, text = 'hello') => new Promise<AlertDelivery>((resolve) => telegram.send(chatId, text, resolve));
  return { telegram, calls, logs, send, now: () => clock };
}

test('a message goes to sendMessage with the chat, the text and no link preview', async () => {
  const r = rig([]);
  const d = await r.send('1234567890', '🔔 BTCUSDT');
  assert.equal(d.ok, true);
  assert.equal(d.messageId, 1001);
  assert.equal(r.calls.length, 1);
  assert.ok(r.calls[0].url.endsWith('/sendMessage'));
  assert.deepEqual(r.calls[0].body, { chat_id: '1234567890', text: '🔔 BTCUSDT', link_preview_options: { is_disabled: true } });
});

test('never more than one request a second, whatever is queued', async () => {
  const r = rig([]);
  const all = await Promise.all([r.send('1'), r.send('2'), r.send('3'), r.send('1')]);
  assert.ok(all.every((d) => d.ok));
  const gaps = r.calls.slice(1).map((c, i) => c.at - r.calls[i].at);
  assert.equal(r.calls.length, 4);
  assert.ok(gaps.every((g) => g >= 1000), `gaps ${gaps}`);
});

test('429: waits the retry_after the API names, then sends again', async () => {
  const r = rig([{ status: 429, body: { ok: false, error_code: 429, description: 'Too Many Requests: retry after 7', parameters: { retry_after: 7 } } }]);
  const d = await r.send('1');
  assert.equal(d.ok, true);
  assert.equal(r.calls.length, 2);
  assert.ok(r.calls[1].at - r.calls[0].at >= 7000, `waited ${r.calls[1].at - r.calls[0].at} ms`);
  assert.equal(r.telegram.stats.retries, 1);
});

test('429 holds every chat back, not only the one that got it', async () => {
  const r = rig([{ status: 429, body: { ok: false, parameters: { retry_after: 5 } } }]);
  await Promise.all([r.send('1'), r.send('2')]);
  assert.equal(r.calls.length, 3);
  assert.ok(r.calls[1].at - r.calls[0].at >= 5000);
});

test('network errors and 5xx: again with a growing wait, then the message goes through', async () => {
  const r = rig([new Error('fetch failed'), { status: 502, body: null }, new Error('fetch failed')]);
  const d = await r.send('1');
  assert.equal(d.ok, true);
  const gaps = r.calls.slice(1).map((c, i) => c.at - r.calls[i].at);
  assert.deepEqual(gaps, [2000, 4000, 8000]);
});

test('a host that stays down: the message is given up after the last attempt, with the reason', async () => {
  const r = rig(Array.from({ length: 10 }, () => new Error('fetch failed')), { maxAttempts: 4 });
  const d = await r.send('1');
  assert.equal(d.ok, false);
  assert.match(d.error!, /could not be reached: fetch failed/);
  assert.equal(r.calls.length, 4);
});

test('a refusal is final and carries the Bot API description', async () => {
  const r = rig([{ status: 403, body: { ok: false, error_code: 403, description: 'Forbidden: bot is not a member of the supergroup chat' } }]);
  const d = await r.send('-1001234567890');
  assert.equal(d.ok, false);
  assert.equal(d.error, 'Forbidden: bot is not a member of the supergroup chat');
  assert.equal(r.calls.length, 1);
  const r2 = rig([{ status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } }]);
  assert.equal((await r2.send('42')).error, 'Bad Request: chat not found');
});

test('a dry-run chat is never sent to', async () => {
  const r = rig([], { dryRunChats: ['0'] });
  const d = await r.send('0');
  assert.deepEqual({ ok: d.ok, dryRun: d.dryRun, messageId: d.messageId }, { ok: true, dryRun: true, messageId: undefined });
  assert.equal(r.calls.length, 0);
  assert.deepEqual(await r.telegram.getChat('0'), { ok: true, dryRun: true, title: 'Test chat (dry run: nothing is sent)', type: 'test' });
  const all = rig([], { dryRunChats: ['*'] });
  assert.equal((await all.send('1234567890')).dryRun, true);
  assert.equal(all.calls.length, 0);
});

test('without a token nothing is sent and the row says why', async () => {
  const r = rig([], { token: null });
  const d = await r.send('1');
  assert.equal(d.ok, false);
  assert.match(d.error!, /token is not set/);
  assert.equal(r.calls.length, 0);
});

test('the token never reaches a log line or an error text', async () => {
  const r = rig([new Error(`request to https://api.telegram.org/bot${TOKEN}/sendMessage failed`), { status: 400, body: { ok: false, description: `echo ${TOKEN}` } }]);
  const d = await r.send('1');
  assert.equal(d.ok, false);
  assert.ok(!JSON.stringify(d).includes(TOKEN));
  assert.ok(!r.logs.join('\n').includes(TOKEN), r.logs.join('\n'));
  assert.ok(r.logs.join('\n').includes('<token>'));
});

test('getChat names a chat or gives the refusal', async () => {
  const r = rig([
    { status: 200, body: { ok: true, result: { id: 1234567890, type: 'private', first_name: 'Example' } } },
    { status: 400, body: { ok: false, description: 'Bad Request: chat not found' } },
  ]);
  assert.deepEqual(await r.telegram.getChat('1234567890'), { ok: true, title: 'Example', type: 'private' });
  assert.deepEqual(await r.telegram.getChat('-5'), { ok: false, error: 'Bad Request: chat not found' });
  assert.ok(r.calls[0].url.endsWith('/getChat'));
});