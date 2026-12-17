import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AlertDelivery, AlertLogEntry } from '../../../src/shared/alerts.ts';
import { Accounts } from '../accounts.ts';
import { AlertsCore } from '../core.ts';
import { AlertsHttp } from '../http.ts';
import { loadStore, saveStore, type Saved } from '../store.ts';
import { Telegram } from '../telegram.ts';

const T0 = Date.UTC(2026, 10, 17, 15, 0, 0);

function rig(saved: Saved | null = null) {
  let clock = T0;
  const sent: Array<{ chatId: string; text: string; done: (d: AlertDelivery) => void }> = [];
  const fired: AlertLogEntry[] = [];
  const symbols: string[][] = [];
  let disk: Saved | null = saved;
  let saves = 0;
  const core = new AlertsCore({
    load: () => disk,
    save: (data) => {
      disk = JSON.parse(JSON.stringify(data));
      saves++;
    },
    send: (chatId, text, done) => sent.push({ chatId, text, done }),
    now: () => clock,
    appUrl: 'http://192.168.1.100:3000',
    log: () => undefined,
    onFired: (e) => fired.push(e),
    onSymbols: (s) => symbols.push(s),
  });
  return {
    core,
    sent,
    fired,
    symbols,
    disk: () => disk,
    saves: () => saves,
    advance: (ms: number) => (clock += ms),
    now: () => clock,
  };
}

const alert = (patch: object = {}) => ({
  symbol: 'BTCUSDT',
  ticker: 'BTCUSDT',
  exchange: 'Binance',
  precision: 2,
  interval: '1m',
  condition: 'cross_up',
  value: 65000,
  trigger: 'once',
  chats: ['1234567890'],
  ...patch,
});

test('once only: fires once, records time and price, stops, and sends one message per chat', () => {
  const r = rig();
  const made = r.core.create(alert({ chats: ['1234567890', '-100200'] }));
  assert.ok(made.ok);
  const id = made.value.id;
  assert.deepEqual(r.symbols.at(-1), ['BTCUSDT']);
  r.core.tick('BTCUSDT', 64990, T0 + 1000);
  r.core.tick('ETHUSDT', 99999, T0 + 1500); // another symbol's price is not this alert's
  assert.equal(r.sent.length, 0);
  r.core.tick('BTCUSDT', 65012.4, T0 + 42 * 60_000 + 9000);
  const a = r.core.get(id)!;
  assert.equal(a.status, 'stopped');
  assert.equal(a.stopReason, 'triggered');
  assert.equal(a.fireCount, 1);
  assert.equal(a.lastFiredPrice, 65012.4);
  assert.equal(a.lastFiredAt, T0 + 42 * 60_000 + 9000);
  assert.equal(r.sent.length, 2);
  assert.equal(r.sent[0].text, '🔔 BTCUSDT (Binance) crossing up 65,000 — now 65,012.4 · 15:42 UTC\nhttp://192.168.1.100:3000/?symbol=BTCUSDT');
  assert.deepEqual(a.deliveries, [
    { chatId: '1234567890', ok: null },
    { chatId: '-100200', ok: null },
  ]);
  assert.equal(r.fired.length, 1);
  assert.equal(r.core.log[0].description, 'BTCUSDT Crossing Up 65,000');
  // The symbol is no longer watched, and more prices do nothing.
  assert.deepEqual(r.symbols.at(-1), []);
  r.core.tick('BTCUSDT', 64000, T0 + 50 * 60_000);
  r.core.tick('BTCUSDT', 66000, T0 + 51 * 60_000);
  assert.equal(r.sent.length, 2);

  // The Bot API answers: one sent, one refused. Row and log both carry it.
  r.sent[0].done({ chatId: '1234567890', ok: true, messageId: 777, at: T0 });
  r.sent[1].done({ chatId: '-100200', ok: false, error: 'Forbidden: bot is not a member of the supergroup chat', at: T0 });
  const after: AlertDelivery[] = r.core.get(id)!.deliveries;
  assert.equal(after[0].messageId, 777);
  assert.equal(after[1].error, 'Forbidden: bot is not a member of the supergroup chat');
  assert.equal(r.core.log[0].deliveries[1].ok, false);
  assert.equal(r.disk()!.alerts[0].deliveries[0].messageId, 777);
});

test('restart: a triggered alert watches again from the next price', () => {
  const r = rig();
  const made = r.core.create(alert());
  assert.ok(made.ok);
  const id = made.value.id;
  r.core.tick('BTCUSDT', 64990, T0);
  r.core.tick('BTCUSDT', 65010, T0 + 1000);
  assert.equal(r.core.get(id)!.status, 'stopped');
  assert.ok(r.core.restart(id).ok);
  assert.equal(r.core.get(id)!.status, 'active');
  assert.deepEqual(r.symbols.at(-1), ['BTCUSDT']);
  // Already above: no crossing until it has been below again.
  r.core.tick('BTCUSDT', 65020, T0 + 2000);
  assert.equal(r.sent.length, 1);
  r.core.tick('BTCUSDT', 64980, T0 + 3000);
  r.core.tick('BTCUSDT', 65001, T0 + 4000);
  assert.equal(r.sent.length, 2);
  assert.equal(r.core.get(id)!.fireCount, 2);
  assert.equal(r.core.log.length, 2);
});

test('edit: the new level is watched from scratch and a stopped alert starts again', () => {
  const r = rig();
  const made = r.core.create(alert());
  assert.ok(made.ok);
  const id = made.value.id;
  r.core.tick('BTCUSDT', 64990, T0);
  assert.ok(r.core.stop(id).ok);
  assert.equal(r.core.get(id)!.stopReason, 'manual');
  r.core.tick('BTCUSDT', 65500, T0 + 1000); // stopped: not looked at
  assert.equal(r.sent.length, 0);
  const edited = r.core.update(id, alert({ value: 66000, chats: ['0'], name: 'range high' }));
  assert.ok(edited.ok);
  assert.equal(edited.value.status, 'active');
  assert.deepEqual(edited.value.chats, ['0']);
  r.core.tick('BTCUSDT', 65500, T0 + 2000);
  r.core.tick('BTCUSDT', 66001, T0 + 3000);
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].chatId, '0');
  assert.ok(r.sent[0].text.startsWith('range high\n🔔 BTCUSDT (Binance) crossing up 66,000'));
  assert.equal(r.core.update('nope', alert()).ok, false);
  assert.equal(r.core.update(id, alert({ value: -1 })).ok, false);
});

test('expiration stops an alert; restart gives it its time again', () => {
  const r = rig();
  const made = r.core.create(alert({ expiresAt: T0 + 3_600_000 }));
  assert.ok(made.ok);
  const id = made.value.id;
  r.core.clock(T0 + 3_599_000, () => true);
  assert.equal(r.core.get(id)!.status, 'active');
  r.core.clock(T0 + 3_600_000, () => true);
  assert.equal(r.core.get(id)!.status, 'stopped');
  assert.equal(r.core.get(id)!.stopReason, 'expired');
  r.advance(4_000_000);
  assert.ok(r.core.restart(id).ok);
  assert.equal(r.core.get(id)!.expiresAt, r.now() + 3_600_000);
});

test('once per bar close fires from the clock only while the feed is up', () => {
  const r = rig();
  const made = r.core.create(alert({ condition: 'greater', value: 100, trigger: 'bar_close', chats: [] }));
  assert.ok(made.ok);
  r.core.tick('BTCUSDT', 101, T0 + 5000);
  r.core.clock(T0 + 63_000, () => false); // feed down: a stale price closes no bar
  assert.equal(r.core.log.length, 0);
  r.core.clock(T0 + 64_000, () => true);
  assert.equal(r.core.log.length, 1);
  assert.equal(r.core.get(made.value.id)!.status, 'active'); // not "once": it keeps watching
  assert.equal(r.sent.length, 0); // no chats: log only
});

test('an alert that triggers more than 15 times in 3 minutes is stopped', () => {
  const r = rig();
  const made = r.core.create(alert({ condition: 'greater', value: 100, trigger: 'bar', interval: '1s', chats: ['0'] }));
  assert.ok(made.ok);
  for (let i = 0; i < 30; i++) r.core.tick('BTCUSDT', 101, T0 + i * 1000);
  const a = r.core.get(made.value.id)!;
  assert.equal(a.status, 'stopped');
  assert.equal(a.stopReason, 'frequent');
  assert.equal(a.fireCount, 15);
  assert.equal(r.sent.length, 15);
});

test('create is idempotent on a client id (a migration that runs twice adds nothing)', () => {
  const r = rig();
  const first = r.core.create(alert({ id: 'legacy-abc' }));
  const again = r.core.create(alert({ id: 'legacy-abc', value: 1 }));
  assert.ok(first.ok && again.ok);
  assert.equal(r.core.alerts.length, 1);
  assert.equal(again.value.value, 65000);
  assert.equal(r.core.create(alert({ id: 'bad id!' })).ok, false);
});

test('restart survival: alerts, what was remembered and the log come back from the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ov-alerts-'));
  const file = join(dir, 'nested', 'alerts.json');
  try {
    const mk = () =>
      new AlertsCore({
        load: () => loadStore(file, () => undefined),
        save: (data) => saveStore(file, data),
        send: (_c, _t, done) => done({ chatId: _c, ok: true, dryRun: true }),
        now: () => T0,
        appUrl: null,
        log: () => undefined,
      });
    const a = mk();
    const one = a.create(alert({ value: 65000 }));
    const two = a.create(alert({ symbol: 'HL:BTC', ticker: 'BTCUSDC.P', exchange: 'Hyperliquid', condition: 'less', value: 1, trigger: 'every_time' }));
    assert.ok(one.ok && two.ok);
    a.tick('BTCUSDT', 64990, T0); // below: remembered
    a.flush();
    assert.deepEqual(readdirSync(join(dir, 'nested')), ['alerts.json']); // no temporary file left behind

    const b = mk();
    assert.equal(b.alerts.length, 2);
    assert.deepEqual(b.activeSymbols(), ['BTCUSDT', 'HL:BTC']);
    // The crossing that happens across the restart is still a crossing.
    b.tick('BTCUSDT', 65010, T0 + 5000);
    assert.equal(b.get(one.value.id)!.status, 'stopped');
    assert.equal(b.log.length, 1);

    const c = mk();
    assert.equal(c.log.length, 1);
    assert.equal(c.get(one.value.id)!.fireCount, 1);
    assert.equal(c.get(two.value.id)!.status, 'active');

    // A file that is not JSON is put aside and the service starts empty instead of dying.
    writeFileSync(file, '{ not json');
    const d = mk();
    assert.equal(d.alerts.length, 0);
    const left = readdirSync(join(dir, 'nested'));
    assert.ok(left.some((f) => f.startsWith('alerts.json.unreadable-')), left.join(' '));
    assert.equal(readFileSync(join(dir, 'nested', left.find((f) => f.startsWith('alerts.json.unreadable-'))!), 'utf8'), '{ not json');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('REST and events: CORS for the app only, create / edit / restart / delete, the stream tells of a trigger, no token anywhere', async () => {
  const TOKEN = '999:never-serve-this';
  const r = rig();
  const telegram = new Telegram({ token: TOKEN, dryRunChats: ['0'], log: () => undefined });
  // The account these calls are made for: the owner's (the first one made from the LAN), whose default chat is the box's.
  const accountsDir = mkdtempSync(join(tmpdir(), 'openview-accounts-'));
  const accounts = new Accounts({ dir: accountsDir, key: Buffer.alloc(32, 3), log: () => undefined, ownerChatId: '1234567890' });
  const mine = accounts.create('lan:127.0.0.1');
  if (!mine.ok) throw new Error('no account');
  const code = mine.value.code;
  const http = new AlertsHttp({
    core: r.core,
    telegram,
    feeds: null,
    accounts,
    origins: ['http://192.168.1.100:3000'],
    defaultChatId: '1234567890',
    dryRunChats: ['0'],
    startedAt: Date.now(),
    log: () => undefined,
  });
  // The rig's core has no onChange wired: do what main.ts does.
  await new Promise<void>((resolve) => http.server.listen(0, '127.0.0.1', resolve));
  const port = (http.server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const origin = 'http://192.168.1.100:3000';
  const call = async (method: string, path: string, body?: unknown, from: string | null = origin) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'x-openview-code': code, ...(from ? { origin: from } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : null };
  };
  try {
    const pre = await fetch(base + '/api/alerts', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'PUT' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), origin);
    assert.match(pre.headers.get('access-control-allow-methods')!, /PUT/);

    const foreign = await call('GET', '/api/alerts', undefined, 'https://evil.example');
    assert.equal(foreign.status, 403);
    assert.equal(foreign.headers.get('access-control-allow-origin'), null);
    assert.equal((await call('POST', '/api/alerts', alert(), 'https://evil.example')).status, 403);
    assert.equal(r.core.alerts.length, 0);
    assert.equal((await call('GET', '/api/alerts', undefined, null)).status, 200); // curl on the LAN

    const empty = await call('GET', '/api/alerts');
    assert.equal(empty.headers.get('access-control-allow-origin'), origin);
    assert.deepEqual(empty.json.alerts, []);
    assert.equal(empty.json.config.defaultChatId, '1234567890');
    assert.deepEqual(empty.json.config.dryRunChats, ['0']);

    const bad = await call('POST', '/api/alerts', alert({ value: 'abc' }));
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /above zero/);
    const notJson = await fetch(base + '/api/alerts', { method: 'POST', headers: { origin, 'x-openview-code': code }, body: '{nope' });
    assert.equal(notJson.status, 400);

    const made = await call('POST', '/api/alerts', alert({ chats: ['0'] }));
    assert.equal(made.status, 201);
    const id = made.json.id;
    assert.equal(made.json.status, 'active');

    // The stream: the state at once, then the trigger.
    // A browser's EventSource cannot set a header: the code rides in the address.
    const stream = await fetch(`${base}/api/events?code=${code}`, { headers: { origin } });
    assert.equal(stream.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const until = async (needle: string) => {
      const deadline = Date.now() + 3000;
      while (!buffer.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`no "${needle}" in the stream: ${buffer.slice(0, 300)}`);
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
      }
    };
    await until('event: state');
    assert.match(buffer, /^retry: 10000/);
    r.core.tick('BTCUSDT', 64990, T0);
    r.core.tick('BTCUSDT', 65010, T0 + 1000);
    http.broadcastFired(r.fired[0]);
    http.broadcastState();
    await until('event: fired');
    await until('"stopReason":"triggered"');
    await reader.cancel();

    const edited = await call('PUT', `/api/alerts/${id}`, alert({ value: 70000, chats: ['0', '-100200'] }));
    assert.equal(edited.status, 200);
    assert.equal(edited.json.value, 70000);
    assert.equal(edited.json.status, 'active');
    assert.equal((await call('POST', `/api/alerts/${id}/stop`)).json.stopReason, 'manual');
    assert.equal((await call('POST', `/api/alerts/${id}/restart`)).json.status, 'active');
    assert.equal((await call('PUT', '/api/alerts/unknown', alert())).status, 404);

    // What Telegram says of a chat is told about the account's own chats: the test chat becomes one first.
    assert.equal((await call('POST', '/api/telegram/check', { chatId: '0' })).json.verified, false);
    const asked = await call('POST', '/api/telegram/verify', { chatId: '0' });
    assert.equal(asked.json.dryRun, true);
    assert.equal((await call('POST', '/api/telegram/confirm', { chatId: '0', check: asked.json.check })).json.verified, true);
    const check = await call('POST', '/api/telegram/check', { chatId: '0' });
    assert.equal(check.json.dryRun, true);
    assert.equal((await call('POST', '/api/telegram/check', { chatId: 'drop table' })).status, 400);

    const health = await call('GET', '/api/health');
    assert.equal(health.json.ok, true);
    assert.equal(health.json.telegram.configured, true);
    assert.equal(health.json.alerts.total, 1);

    assert.equal((await call('DELETE', '/api/log')).status, 200);
    assert.equal(r.core.log.length, 0);
    assert.equal((await call('DELETE', `/api/alerts/${id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/alerts/${id}`)).status, 404);
    assert.equal((await call('GET', '/api/nothing')).status, 404);

    // Nothing served ever carries the token.
    for (const path of ['/api/health', '/api/alerts']) assert.ok(!(await call('GET', path)).text.includes(TOKEN));
  } finally {
    http.close();
    rmSync(accountsDir, { recursive: true, force: true });
  }
});

test("a request for a host name that is not the box's (a page that pointed its own name at the box) is refused; the box's names and addresses are served, also one it got later", async () => {
  const r = rig();
  const telegram = new Telegram({ token: null, dryRunChats: [], log: () => undefined });
  let list = ['http://192.168.1.100:3000', 'http://chart-host:3000'];
  const accountsDir = mkdtempSync(join(tmpdir(), 'openview-accounts-'));
  const accounts = new Accounts({ dir: accountsDir, key: Buffer.alloc(32, 3), log: () => undefined });
  const mine = accounts.create('lan:127.0.0.1');
  if (!mine.ok) throw new Error('no account');
  const code = mine.value.code;
  const http = new AlertsHttp({ core: r.core, telegram, feeds: null, accounts, origins: () => list, defaultChatId: '1', dryRunChats: [], startedAt: Date.now(), log: () => undefined });
  await new Promise<void>((resolve) => http.server.listen(0, '127.0.0.1', resolve));
  const port = (http.server.address() as { port: number }).port;
  const get = (host: string, origin?: string) =>
    new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/api/alerts', method: 'GET', headers: { host, 'x-openview-code': code, ...(origin ? { origin } : {}) } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
  try {
    assert.equal(await get(`127.0.0.1:${port}`), 200);
    assert.equal(await get('localhost:3010'), 200);
    assert.equal(await get('192.168.1.100:3010', 'http://192.168.1.100:3000'), 200);
    // A browser sends the name in lower case whatever the box calls itself; a tool may not.
    assert.equal(await get('chart-host:3010', 'http://chart-host:3000'), 200);
    assert.equal(await get('Chart-Host:3010'), 200);
    assert.equal(await get('evil.example:3010'), 403);
    assert.equal(await get('evil.example'), 403);
    // The list is read at each request: an address the box got later is let in without a restart.
    assert.equal(await get('192.168.1.99:3010', 'http://192.168.1.99:3000'), 403);
    list = [...list, 'http://192.168.1.99:3000'];
    assert.equal(await get('192.168.1.99:3010', 'http://192.168.1.99:3000'), 200);
  } finally {
    http.close();
    rmSync(accountsDir, { recursive: true, force: true });
  }
});